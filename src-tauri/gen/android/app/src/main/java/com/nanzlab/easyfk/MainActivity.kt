package com.nanzlab.easyfk

import android.os.Bundle
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import org.json.JSONObject
import kotlin.math.abs

/**
 * EasyFK activity. In addition to the Tauri WebView it forwards live gamepad
 * input (button presses and stick motion from a Bluetooth/USB HID gamepad)
 * into the WebView as `easyfk-live-input` CustomEvents, which the Studio
 * macro recorder consumes. Events are not consumed: normal dispatch continues.
 */
class MainActivity : TauriActivity() {
  private var webViewRef: WebView? = null
  private var lastAxes = FloatArray(6)
  private var vaderUsbBridge: VaderUsbBridge? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = webView
    // Keep the app chrome fixed-scale; only the LCD editor handles its own
    // pinch gestures inside the page.
    webView.settings.setSupportZoom(false)
    webView.settings.builtInZoomControls = false
    webView.settings.displayZoomControls = false
    webView.overScrollMode = android.view.View.OVER_SCROLL_NEVER
    vaderUsbBridge = VaderUsbBridge(applicationContext)
    webView.addJavascriptInterface(vaderUsbBridge!!, "EasyFkVaderUsb")
  }

  override fun onDestroy() {
    vaderUsbBridge?.shutdown()
    vaderUsbBridge = null
    webViewRef = null
    super.onDestroy()
  }

  private fun labelForKeyCode(code: Int): String? = when (code) {
    KeyEvent.KEYCODE_BUTTON_MODE -> "Guide"
    KeyEvent.KEYCODE_BUTTON_C -> "C"
    KeyEvent.KEYCODE_BUTTON_Z -> "Z"
    in KeyEvent.KEYCODE_BUTTON_1..KeyEvent.KEYCODE_BUTTON_16 -> "Button ${code - KeyEvent.KEYCODE_BUTTON_1 + 1}"
    KeyEvent.KEYCODE_BUTTON_A -> "A"
    KeyEvent.KEYCODE_BUTTON_B -> "B"
    KeyEvent.KEYCODE_BUTTON_X -> "X"
    KeyEvent.KEYCODE_BUTTON_Y -> "Y"
    KeyEvent.KEYCODE_BUTTON_L1 -> "LB"
    KeyEvent.KEYCODE_BUTTON_R1 -> "RB"
    KeyEvent.KEYCODE_BUTTON_L2 -> "LT"
    KeyEvent.KEYCODE_BUTTON_R2 -> "RT"
    KeyEvent.KEYCODE_BUTTON_THUMBL -> "L3"
    KeyEvent.KEYCODE_BUTTON_THUMBR -> "R3"
    KeyEvent.KEYCODE_BUTTON_SELECT -> "View"
    KeyEvent.KEYCODE_BUTTON_START -> "Menu"
    KeyEvent.KEYCODE_DPAD_UP -> "D-pad Up"
    KeyEvent.KEYCODE_DPAD_DOWN -> "D-pad Down"
    KeyEvent.KEYCODE_DPAD_LEFT -> "D-pad Left"
    KeyEvent.KEYCODE_DPAD_RIGHT -> "D-pad Right"
    else -> null
  }

  private fun forward(detail: JSONObject) {
    val wv = webViewRef ?: return
    val js = "window.dispatchEvent(new CustomEvent('easyfk-live-input',{detail:${detail.toString()}}))"
    wv.post { wv.evaluateJavascript(js, null) }
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    val label = labelForKeyCode(event.keyCode)
    val fromGamepad = event.isFromSource(InputDevice.SOURCE_GAMEPAD) ||
      event.isFromSource(InputDevice.SOURCE_DPAD) ||
      event.isFromSource(InputDevice.SOURCE_JOYSTICK)
    if (label != null && fromGamepad) {
      when (event.action) {
        KeyEvent.ACTION_DOWN -> if (event.repeatCount == 0) {
          forward(JSONObject().put("kind", "key").put("label", label).put("down", true))
        }
        KeyEvent.ACTION_UP -> forward(
          JSONObject().put("kind", "key").put("label", label).put("down", false)
        )
      }
    }
    return super.dispatchKeyEvent(event)
  }

  override fun onGenericMotionEvent(event: MotionEvent): Boolean {
    if (event.isFromSource(InputDevice.SOURCE_JOYSTICK) ||
      event.isFromSource(InputDevice.SOURCE_DPAD)
    ) {
      val axes = floatArrayOf(
        event.getAxisValue(MotionEvent.AXIS_X),
        event.getAxisValue(MotionEvent.AXIS_Y),
        event.getAxisValue(MotionEvent.AXIS_Z),
        event.getAxisValue(MotionEvent.AXIS_RZ),
        event.getAxisValue(MotionEvent.AXIS_HAT_X),
        event.getAxisValue(MotionEvent.AXIS_HAT_Y)
      )
      var changed = false
      for (i in axes.indices) {
        if (abs(axes[i] - lastAxes[i]) > 0.04f) changed = true
      }
      if (changed) {
        lastAxes = axes
        forward(
          JSONObject()
            .put("kind", "motion")
            .put("lx", axes[0].toDouble())
            .put("ly", axes[1].toDouble())
            .put("rx", axes[2].toDouble())
            .put("ry", axes[3].toDouble())
            .put("hatX", axes[4].toDouble())
            .put("hatY", axes[5].toDouble())
        )
      }
    }
    return super.onGenericMotionEvent(event)
  }
}
