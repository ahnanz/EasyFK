package com.nanzlab.easyfk

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Build
import android.webkit.JavascriptInterface
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

/**
 * Small USB-HID host bridge for the Flydigi Vader 5 Pro.
 *
 * USB discovery/permission/endpoint I/O is kept in Android's UsbManager. The
 * WebView only receives a narrowly scoped interface for devices with the
 * Flydigi VID/PID; higher-level protocol validation stays in the app.
 */
class VaderUsbBridge(private val context: Context) {
  companion object {
    const val VENDOR_ID = 0x37D7
    const val PRODUCT_ID = 0x2401
    private const val ACTION_USB_PERMISSION = "com.nanzlab.easyfk.VADER_USB_PERMISSION"
    private const val PERMISSION_REQUEST = 0x5641
  }

  private data class Session(
    val device: UsbDevice,
    val connection: UsbDeviceConnection,
    val usbInterface: UsbInterface,
    val input: UsbEndpoint,
    val output: UsbEndpoint,
    val outputReportId: Int,
    val inputReportIds: List<Int>,
    val outputDataSize: Int
  )

  private val manager = context.getSystemService(Context.USB_SERVICE) as UsbManager
  private val sessions = ConcurrentHashMap<String, Session>()
  @Volatile private var lastPermissionDevice: String? = null
  @Volatile private var lastPermissionGranted: Boolean = false

  private val permissionReceiver = object : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
      if (intent.action != ACTION_USB_PERMISSION) return
      val device = if (Build.VERSION.SDK_INT >= 33) {
        intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
      } else {
        @Suppress("DEPRECATION")
        intent.getParcelableExtra(UsbManager.EXTRA_DEVICE)
      }
      lastPermissionDevice = device?.deviceName
      lastPermissionGranted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
    }
  }

  init {
    ContextCompat.registerReceiver(
      context,
      permissionReceiver,
      IntentFilter(ACTION_USB_PERMISSION),
      ContextCompat.RECEIVER_NOT_EXPORTED
    )
  }

  @JavascriptInterface
  fun listDevices(): String {
    val result = JSONArray()
    manager.deviceList.values
      .filter { it.vendorId == VENDOR_ID && it.productId == PRODUCT_ID }
      .sortedBy { it.deviceName }
      .forEach { device ->
        val interfaces = JSONArray()
        for (i in 0 until device.interfaceCount) {
          val intf = device.getInterface(i)
          val endpoints = JSONArray()
          for (e in 0 until intf.endpointCount) {
            val ep = intf.getEndpoint(e)
            endpoints.put(
              JSONObject()
                .put("address", ep.address)
                .put("direction", if (ep.direction == UsbConstants.USB_DIR_IN) "in" else "out")
                .put("type", ep.type)
                .put("maxPacketSize", ep.maxPacketSize)
            )
          }
          interfaces.put(
            JSONObject()
              .put("id", intf.id)
              .put("class", intf.interfaceClass)
              .put("subclass", intf.interfaceSubclass)
              .put("protocol", intf.interfaceProtocol)
              .put("endpoints", endpoints)
          )
        }
        result.put(
          JSONObject()
            .put("deviceName", device.deviceName)
            .put("vendorId", device.vendorId)
            .put("productId", device.productId)
            .put("manufacturer", device.manufacturerName ?: "")
            .put("product", device.productName ?: "Flydigi USB device")
            .put("serialNumber", if (manager.hasPermission(device)) runCatching { device.serialNumber }.getOrNull() ?: "" else "")
            .put("permissionGranted", manager.hasPermission(device))
            .put("interfaces", interfaces)
        )
      }
    return result.toString()
  }

  @JavascriptInterface
  fun requestPermission(deviceName: String): String {
    val device = findDevice(deviceName) ?: return error("Flydigi USB device is no longer attached")
    if (manager.hasPermission(device)) return JSONObject().put("granted", true).toString()
    lastPermissionDevice = null
    lastPermissionGranted = false
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or
      (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
    val intent = Intent(ACTION_USB_PERMISSION).setPackage(context.packageName)
    val permission = PendingIntent.getBroadcast(context, PERMISSION_REQUEST, intent, flags)
    manager.requestPermission(device, permission)
    return JSONObject().put("granted", false).put("requested", true).toString()
  }

  @JavascriptInterface
  fun hasPermission(deviceName: String): Boolean {
    val device = findDevice(deviceName) ?: return false
    return manager.hasPermission(device)
  }

  private data class HidLayout(val outputId: Int, val inputIds: List<Int>, val outputDataSize: Int, val usagePage: Int, val usage: Int)

  private fun readHidLayout(connection: UsbDeviceConnection, intf: UsbInterface): HidLayout? {
    val descriptor = ByteArray(4096)
    val length = connection.controlTransfer(
      0x81, 0x06, 0x2200, intf.id, descriptor, descriptor.size, 1000
    )
    if (length <= 0) return null
    val sizes = mutableMapOf<Pair<Int, Int>, Int>()
    val globals = mutableMapOf("page" to 0, "id" to 0, "size" to 0, "count" to 0)
    val stack = mutableListOf<Map<String, Int>>()
    val vendorCollections = mutableListOf<Boolean>()
    var localUsage = 0
    var topUsagePage = 0
    var topUsage = 0
    var pos = 0
    while (pos < length) {
      val prefix = descriptor[pos++].toInt() and 0xff
      if (prefix == 0xfe) {
        if (pos + 2 > length) return null
        val longSize = descriptor[pos].toInt() and 0xff
        pos += 2
        pos += longSize
        continue
      }
      val size = when (prefix and 0x03) { 0 -> 0; 1 -> 1; 2 -> 2; else -> 4 }
      if (pos + size > length) return null
      var value = 0
      for (i in 0 until size) value = value or ((descriptor[pos + i].toInt() and 0xff) shl (8 * i))
      pos += size
      val kind = (prefix shr 2) and 0x03
      val tag = (prefix shr 4) and 0x0f
      if (kind == 1) {
        when (tag) {
          0 -> globals["page"] = value
          7 -> globals["size"] = value
          8 -> globals["id"] = value
          9 -> globals["count"] = value
          10 -> stack.add(globals.toMap())
          11 -> if (stack.isNotEmpty()) globals.putAll(stack.removeAt(stack.lastIndex)) else return null
        }
      } else if (kind == 2 && tag == 0) {
        localUsage = value and 0xffff
      } else if (kind == 0) {
        when (tag) {
          10 -> {
            if (vendorCollections.isEmpty()) {
              topUsagePage = globals["page"] ?: 0
              topUsage = localUsage
            }
            val page = globals["page"] ?: 0
            vendorCollections.add(page == 0xffa0 || page == 0xffef || page == 0xffee || vendorCollections.any { it })
            localUsage = 0
          }
          12 -> if (vendorCollections.isNotEmpty()) vendorCollections.removeAt(vendorCollections.lastIndex) else return null
          8, 9 -> {
            if (vendorCollections.any { it }) {
              val key = tag to (globals["id"] ?: 0)
              sizes[key] = (sizes[key] ?: 0) + (globals["size"] ?: 0) * (globals["count"] ?: 0)
            }
            localUsage = 0
          }
          else -> localUsage = 0
        }
      }
    }
    val outputs = sizes.filterKeys { it.first == 9 }
    val inputs = sizes.filterKeys { it.first == 8 }.keys.map { it.second }.distinct().sorted()
    if (outputs.size != 1 || inputs.isEmpty()) return null
    val (key, bits) = outputs.entries.first().let { it.key to it.value }
    // Legacy 7.1 reports are 31 data bytes plus a HID report ID (248 bits);
    // GPA6 reports are larger. Keep both within the USB HID packet bound.
    if (bits <= 0 || bits % 8 != 0 || bits !in 8..512) return null
    return HidLayout(key.second, inputs, bits / 8, topUsagePage, topUsage)
  }

  @JavascriptInterface
  fun openDevice(deviceName: String): String {
    try {
      val device = findDevice(deviceName) ?: return error("Flydigi USB device is no longer attached")
      if (!manager.hasPermission(device)) return error("Android USB permission is not granted yet")
      sessions[deviceName]?.let { return JSONObject().put("opened", true).put("deviceName", deviceName).toString() }
      val candidates = (0 until device.interfaceCount).map { device.getInterface(it) }
        .filter { intf ->
          val directions = (0 until intf.endpointCount).map { intf.getEndpoint(it).direction }.toSet()
          UsbConstants.USB_DIR_IN in directions && UsbConstants.USB_DIR_OUT in directions
        }
      val connection = manager.openDevice(device) ?: return error("Android could not open the Flydigi USB device")
      val selected = candidates.mapNotNull { intf -> readHidLayout(connection, intf)?.let { intf to it } }
        .firstOrNull { (_, layout) -> layout.usagePage == 0xffa0 && layout.usage == 1 }
      if (selected == null) {
        connection.close()
        return error("Could not identify the Flydigi configuration HID interface (usage page FFA0, usage 1). No commands were sent.")
      }
      val (usbInterface, layout) = selected
      if (!connection.claimInterface(usbInterface, true)) {
        connection.close()
        return error("Could not claim the Flydigi configuration HID interface; close other apps using the controller")
      }
      val input = (0 until usbInterface.endpointCount)
        .map { usbInterface.getEndpoint(it) }
        .first { it.direction == UsbConstants.USB_DIR_IN }
      val output = (0 until usbInterface.endpointCount)
        .map { usbInterface.getEndpoint(it) }
        .first { it.direction == UsbConstants.USB_DIR_OUT }
      sessions[deviceName] = Session(device, connection, usbInterface, input, output, layout.outputId, layout.inputIds, layout.outputDataSize)
      return JSONObject()
        .put("opened", true)
        .put("deviceName", deviceName)
        .put("interfaceId", usbInterface.id)
        .put("interfaceUsagePage", layout.usagePage)
        .put("interfaceUsage", layout.usage)
        .put("inputPacketSize", input.maxPacketSize)
        .put("outputPacketSize", output.maxPacketSize)
        .put("outputReportId", layout.outputId)
        .put("inputReportIds", JSONArray(layout.inputIds))
        .put("outputDataSize", layout.outputDataSize)
        .put("descriptorParsed", true)
        .toString()
    } catch (e: Exception) {
      return error(e.message ?: "USB open failed")
    }
  }

  @JavascriptInterface
  fun writeReport(deviceName: String, reportHex: String, unnumbered: Boolean): String {
    return try {
      val session = sessions[deviceName] ?: return error("Flydigi USB device is not open")
      val normalized = reportHex.filterNot { it.isWhitespace() || it == ':' }
      if (normalized.length < 2 || normalized.length > 130 || normalized.length % 2 != 0 || !normalized.matches(Regex("[0-9a-fA-F]+"))) {
        return error("Invalid HID report hex")
      }
      val report = ByteArray(normalized.length / 2) { i -> normalized.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
      val wire = if (unnumbered) byteArrayOf(0) + report.copyOfRange(1, report.size) else report
      synchronized(session) {
        val count = session.connection.bulkTransfer(session.output, wire, wire.size, 1500)
        if (count != wire.size) error("Short HID write (${count}/${wire.size} bytes)")
        else JSONObject().put("written", count).toString()
      }
    } catch (e: Exception) {
      error(e.message ?: "HID write failed")
    }
  }

  @JavascriptInterface
  fun readReport(deviceName: String, timeoutMs: Int, unnumbered: Boolean): String {
    return try {
      val session = sessions[deviceName] ?: return error("Flydigi USB device is not open")
      val timeout = timeoutMs.coerceIn(1, 5000)
      synchronized(session) {
        val capacity = maxOf(64, session.input.maxPacketSize)
        val buffer = ByteArray(capacity)
        val count = session.connection.bulkTransfer(session.input, buffer, buffer.size, timeout)
        if (count < 0) JSONObject().put("timeout", true).toString()
        else {
          val data = buffer.copyOf(count)
          JSONObject().put("timeout", false).put("reportHex", data.joinToString("") { "%02x".format(it) }).toString()
        }
      }
    } catch (e: Exception) {
      error(e.message ?: "HID read failed")
    }
  }

  @JavascriptInterface
  fun closeDevice(deviceName: String): String {
    close(deviceName)
    return JSONObject().put("closed", true).toString()
  }

  fun shutdown() {
    sessions.keys.toList().forEach(::close)
    runCatching { context.unregisterReceiver(permissionReceiver) }
  }

  private fun close(deviceName: String) {
    sessions.remove(deviceName)?.let { session ->
      runCatching { session.connection.releaseInterface(session.usbInterface) }
      runCatching { session.connection.close() }
    }
  }

  private fun findDevice(deviceName: String): UsbDevice? = manager.deviceList.values.firstOrNull {
    it.deviceName == deviceName && it.vendorId == VENDOR_ID && it.productId == PRODUCT_ID
  }

  private fun error(message: String): String = JSONObject().put("error", message).toString()
}
