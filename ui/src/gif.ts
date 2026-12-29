// Small, dependency-free GIF87a/89a decoder used by the LCD artwork editor.
// It composites each frame onto the logical screen (honouring transparency,
// disposal methods and interlacing) and returns full-screen RGBA frames.

export type GifFrame = {
  rgba: Uint8ClampedArray;
  durationMs: number;
};

export type DecodedGif = {
  width: number;
  height: number;
  frames: GifFrame[];
  /**
   * Netscape/ANIMEXTS loop count exactly as stored:
   * - `null`: no loop extension was present — play once.
   * - `0`: loop forever.
   * - `N > 0`: repeat N times after the first play.
   */
  loopCount: number | null;
};

export const MAX_GIF_SIDE = 2048;
export const MAX_GIF_FRAMES = 500;
export const MAX_GIF_TOTAL_PIXELS = 40_000_000;

class ByteReader {
  pos = 0;
  constructor(readonly data: Uint8Array) {}

  remaining() {
    return this.data.length - this.pos;
  }

  u8(): number {
    if (this.pos >= this.data.length) throw new Error("Truncated GIF data");
    return this.data[this.pos++];
  }

  u16(): number {
    if (this.pos + 2 > this.data.length) throw new Error("Truncated GIF data");
    const value = this.data[this.pos] | (this.data[this.pos + 1] << 8);
    this.pos += 2;
    return value;
  }

  bytes(length: number): Uint8Array {
    if (length < 0 || this.pos + length > this.data.length) throw new Error("Truncated GIF data");
    const out = this.data.subarray(this.pos, this.pos + length);
    this.pos += length;
    return out;
  }

  skip(length: number) {
    if (length < 0 || this.pos + length > this.data.length) throw new Error("Truncated GIF data");
    this.pos += length;
  }

  skipSubBlocks() {
    for (;;) {
      const size = this.u8();
      if (size === 0) return;
      this.skip(size);
    }
  }

  readSubBlocks(): Uint8Array {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const size = this.u8();
      if (size === 0) break;
      const chunk = this.bytes(size);
      chunks.push(chunk);
      total += chunk.length;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let text = "";
  for (let i = 0; i < length; i++) text += String.fromCharCode(bytes[start + i] ?? 0);
  return text;
}

function decodeLzw(data: Uint8Array, minCodeSize: number, maxPixels: number): Uint8Array {
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  const tableSize = 4096;
  const prefix = new Int32Array(tableSize);
  const suffix = new Uint8Array(tableSize);
  const stack = new Uint8Array(tableSize + 1);
  for (let i = 0; i < clear; i++) suffix[i] = i;

  let codeSize = minCodeSize + 1;
  let next = end + 1;
  let oldCode = -1;
  let firstChar = 0;
  let datum = 0;
  let bits = 0;
  let pos = 0;
  let outLength = 0;
  const out = new Uint8Array(maxPixels);

  const readCode = (): number => {
    while (bits < codeSize) {
      if (pos >= data.length) return -1;
      datum |= data[pos++] << bits;
      bits += 8;
    }
    const code = datum & ((1 << codeSize) - 1);
    datum >>>= codeSize;
    bits -= codeSize;
    return code;
  };

  for (;;) {
    let code = readCode();
    if (code < 0) break;
    if (code === clear) {
      codeSize = minCodeSize + 1;
      next = end + 1;
      oldCode = -1;
      continue;
    }
    if (code === end) break;
    const inCode = code;
    let sp = 0;
    if (code >= next) {
      if (oldCode < 0) break;
      stack[sp++] = firstChar;
      code = oldCode;
    }
    let guard = 0;
    while (code >= clear) {
      if (code >= next || sp >= stack.length || ++guard > tableSize) {
        sp = -1;
        break;
      }
      stack[sp++] = suffix[code];
      code = prefix[code];
    }
    if (sp < 0 || code < 0 || code >= clear) break;
    firstChar = suffix[code];
    stack[sp++] = firstChar;
    if (oldCode >= 0 && next < tableSize) {
      prefix[next] = oldCode;
      suffix[next] = firstChar;
      next++;
      if (next === 1 << codeSize && codeSize < 12) codeSize++;
    }
    oldCode = inCode;
    while (sp > 0 && outLength < maxPixels) out[outLength++] = stack[--sp];
    if (outLength >= maxPixels) break;
  }
  return out.subarray(0, outLength);
}

export function decodeGif(input: Uint8Array): DecodedGif {
  const r = new ByteReader(input);
  const signature = ascii(r.bytes(6), 0, 6);
  if (signature !== "GIF87a" && signature !== "GIF89a") throw new Error("Not a GIF file");

  const width = r.u16();
  const height = r.u16();
  if (width < 1 || height < 1) throw new Error("GIF has invalid dimensions");
  if (width > MAX_GIF_SIDE || height > MAX_GIF_SIDE) {
    throw new Error(`GIF is too large (${width} × ${height}); the maximum is ${MAX_GIF_SIDE} × ${MAX_GIF_SIDE}`);
  }
  const packed = r.u8();
  const backgroundIndex = r.u8();
  r.u8(); // pixel aspect ratio

  let globalPalette: Uint8Array | null = null;
  if (packed & 0x80) {
    const entries = 1 << ((packed & 0x07) + 1);
    globalPalette = r.bytes(entries * 3);
  }

  const background: [number, number, number, number] = [0, 0, 0, 0];
  if (globalPalette && backgroundIndex * 3 + 2 < globalPalette.length) {
    background[0] = globalPalette[backgroundIndex * 3];
    background[1] = globalPalette[backgroundIndex * 3 + 1];
    background[2] = globalPalette[backgroundIndex * 3 + 2];
    background[3] = 255;
  }

  const canvas = new Uint8ClampedArray(width * height * 4);
  const pixelCount = width * height;
  for (let i = 0; i < pixelCount; i++) canvas.set(background, i * 4);

  const frames: GifFrame[] = [];
  let loopCount: number | null = null;
  let delayCs = 0;
  let disposal = 0;
  let transparentFlag = false;
  let transparentIndex = 0;

  const resetGce = () => {
    delayCs = 0;
    disposal = 0;
    transparentFlag = false;
    transparentIndex = 0;
  };

  for (;;) {
    if (r.remaining() <= 0) break;
    const block = r.u8();
    if (block === 0x3b) break; // trailer
    if (block === 0x21) {
      const label = r.u8();
      if (label === 0xf9) {
        const size = r.u8();
        if (size < 4) throw new Error("Invalid GIF graphic control block");
        const gce = r.bytes(size);
        disposal = (gce[0] >> 2) & 0x07;
        transparentFlag = (gce[0] & 0x01) !== 0;
        delayCs = gce[1] | (gce[2] << 8);
        transparentIndex = gce[3];
        r.skipSubBlocks();
      } else if (label === 0xff) {
        const app = r.readSubBlocks();
        const appId = app.length >= 11 ? ascii(app, 0, 11) : "";
        if (app.length >= 14 && (appId === "NETSCAPE2.0" || appId === "ANIMEXTS1.0") && app[11] === 1) {
          loopCount = app[12] | (app[13] << 8);
        }
      } else {
        r.skipSubBlocks();
      }
      continue;
    }
    if (block === 0x2c) {
      const left = r.u16();
      const top = r.u16();
      const imageWidth = r.u16();
      const imageHeight = r.u16();
      if (imageWidth < 1 || imageHeight < 1) throw new Error("GIF frame has invalid dimensions");
      const imagePacked = r.u8();
      const interlaced = (imagePacked & 0x40) !== 0;
      let localPalette: Uint8Array | null = null;
      if (imagePacked & 0x80) {
        const entries = 1 << ((imagePacked & 0x07) + 1);
        localPalette = r.bytes(entries * 3);
      }
      const palette = localPalette ?? globalPalette;
      if (!palette) throw new Error("GIF has no colour table");
      const minCodeSize = r.u8();
      if (minCodeSize < 2 || minCodeSize > 8) throw new Error("GIF has an unsupported LZW code size");
      const compressed = r.readSubBlocks();
      const indices = decodeLzw(compressed, minCodeSize, imageWidth * imageHeight);

      if (frames.length >= MAX_GIF_FRAMES) throw new Error(`GIF has too many frames (maximum ${MAX_GIF_FRAMES})`);
      if ((frames.length + 1) * pixelCount > MAX_GIF_TOTAL_PIXELS) {
        throw new Error("GIF is too large to decode on this phone; try a smaller or shorter GIF");
      }

      const before = disposal === 3 ? canvas.slice() : null;

      const rowOrder: number[] = [];
      if (interlaced) {
        const passes: Array<[number, number]> = [[0, 8], [4, 8], [2, 4], [1, 2]];
        for (const [start, step] of passes) {
          for (let y = start; y < imageHeight; y += step) rowOrder.push(y);
        }
      }

      const paletteEntries = Math.floor(palette.length / 3);
      let sourcePos = 0;
      for (let row = 0; row < imageHeight; row++) {
        const y = top + (interlaced ? rowOrder[row] : row);
        if (y >= height) {
          sourcePos += imageWidth;
          continue;
        }
        for (let x = 0; x < imageWidth; x++) {
          const index = sourcePos < indices.length ? indices[sourcePos] : 0;
          sourcePos++;
          if (transparentFlag && index === transparentIndex) continue;
          const destX = left + x;
          if (destX >= width || index >= paletteEntries) continue;
          const dest = (y * width + destX) * 4;
          const p = index * 3;
          canvas[dest] = palette[p];
          canvas[dest + 1] = palette[p + 1];
          canvas[dest + 2] = palette[p + 2];
          canvas[dest + 3] = 255;
        }
      }

      const durationMs = delayCs <= 1 ? 100 : delayCs * 10;
      frames.push({ rgba: canvas.slice(), durationMs });

      // Apply this frame's disposal method to the canvas for the next frame.
      if (disposal === 2) {
        const x0 = Math.max(0, Math.min(width, left));
        const y0 = Math.max(0, Math.min(height, top));
        const x1 = Math.max(0, Math.min(width, left + imageWidth));
        const y1 = Math.max(0, Math.min(height, top + imageHeight));
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            canvas.set(background, (y * width + x) * 4);
          }
        }
      } else if (disposal === 3 && before) {
        canvas.set(before);
      }
      resetGce();
      continue;
    }
    if (block === 0x00) continue; // stray terminator between blocks
    throw new Error(`Unexpected GIF block 0x${block.toString(16)}`);
  }

  if (frames.length === 0) throw new Error("GIF contains no frames");
  return { width, height, frames, loopCount };
}
