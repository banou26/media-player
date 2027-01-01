export type PgsComposition = { x: number, y: number, width: number, height: number, rgba: Uint8ClampedArray }
export type PgsDisplaySet = { pts: number, width: number, height: number, compositions: PgsComposition[] }

type Rect = Omit<PgsComposition, 'rgba'>
type Placement = { id: number, window: number, x: number, y: number, crop?: Rect }
type Presentation = { pts: number, width: number, height: number, palette: number, placements: Placement[] }
type Bitmap = { width: number, height: number, pixels: Uint8Array }
type Fragment = { width: number, height: number, version: number, size: number, rle: Uint8Array, used: number }
type Palette = Map<number, Uint8Array>

const PDS = 0x14
const ODS = 0x15
const PCS = 0x16
const WDS = 0x17
const END = 0x80

const maxBytes = 16 * 1024 * 1024
const validSize = (w: number, h: number) => w > 0 && h > 0 && w <= 4096 && h <= 4096
const word = (b: Uint8Array, i: number) => b[i]! * 256 + b[i + 1]!
const rect = (b: Uint8Array, i: number): Rect => ({
  x: word(b, i), y: word(b, i + 2), width: word(b, i + 4), height: word(b, i + 6),
})

// Keep the source entries across partial palette updates. Blu-ray uses video range Y, Cr, Cb.
const colors = (palette: Palette, height: number) => {
  const rgba = new Uint8ClampedArray(256 * 4)
  const [kr, kb] = height >= 720 ? [0.2126, 0.0722] : [0.299, 0.114]
  for (const [index, entry] of palette) {
    const y = (entry[0]! - 16) * 255 / 219
    const red = (entry[1]! - 128) * 255 / 224 * 2 * (1 - kr)
    const blue = (entry[2]! - 128) * 255 / 224 * 2 * (1 - kb)
    const i = index * 4
    rgba[i] = y + red
    rgba[i + 1] = y - (kr * red + kb * blue) / (1 - kr - kb)
    rgba[i + 2] = y + blue
    rgba[i + 3] = entry[3]!
  }
  // Copy whole RGBA pixels using the same native byte order at both ends.
  return new Uint32Array(rgba.buffer)
}

const decode = ({ width, height, rle }: Fragment): Bitmap | null => {
  if (rle.length < 2 * (height - 1) + 1) return null
  const pixels = new Uint8Array(width * height)
  let x = 0
  let y = 0
  for (let i = 0; i < rle.length;) {
    if (y >= height) return null
    let color = rle[i++]!
    let count = 1
    if (!color) {
      if (i >= rle.length) return null
      const flags = rle[i++]!
      if (!flags) {
        x = 0
        y++
        continue
      }
      count = flags & 0x3f
      if (flags & 0x40) {
        if (i >= rle.length) return null
        count = count * 256 + rle[i++]!
      }
      if (flags & 0x80) {
        if (i >= rle.length) return null
        color = rle[i++]!
      }
    }
    if (x + count > width) return null
    const start = y * width + x
    if (count === 1) pixels[start] = color
    else pixels.fill(color, start, start + count)
    x += count
  }
  if (y < height && (y !== height - 1 || x !== width)) return null
  return { width, height, pixels }
}

/** Accept complete container segments across packets. END commits at the PCS presentation time. */
export const createPgsPacketParser = () => {
  const objects = new Map<number, Bitmap | Fragment>()
  const palettes = new Map<number, Palette>()
  const windows = new Map<number, Rect>()
  let stored = 0
  let current: Presentation | null = null
  let previous: Placement[] = []

  const reset = () => {
    objects.clear()
    palettes.clear()
    windows.clear()
    stored = 0
    current = null
    previous = []
  }

  const readObject = (b: Uint8Array) => {
    if (b.length < 4) return
    const id = word(b, 0)
    const version = b[2]!
    const flags = b[3]!
    const first = flags & 0x80
    const last = flags & 0x40
    const old = objects.get(id)
    let object: Fragment
    if (first) {
      if (b.length < 11) return
      const size = b[4]! * 65536 + word(b, 5) - 4
      const width = word(b, 7)
      const height = word(b, 9)
      if (!validSize(width, height) || size <= 0 || size > maxBytes) return
      object = { width, height, version, size, rle: new Uint8Array(0), used: 0 }
    } else {
      if (!old || !('rle' in old) || old.version !== version) return
      object = old
    }
    if (old) {
      stored -= 'pixels' in old ? old.pixels.length : old.rle.length
      objects.delete(id)
    }
    const data = b.subarray(first ? 11 : 4)
    const used = object.used + data.length
    if (used > object.size || (last && used !== object.size) || stored + used > maxBytes) return
    // Grow only as bytes arrive. A first fragment can advertise nearly 16 MiB.
    if (used > object.rle.length) {
      const capacity = Math.min(object.size, maxBytes - stored, Math.max(used, object.rle.length * 2))
      const rle = new Uint8Array(capacity)
      rle.set(object.rle)
      object.rle = rle
    }
    object.rle.set(data, object.used)
    object.used = used
    if (!last) {
      objects.set(id, object)
      stored += object.rle.length
    } else if (stored + object.width * object.height <= maxBytes) {
      const bitmap = decode(object)
      if (!bitmap) return
      objects.set(id, bitmap)
      stored += bitmap.pixels.length
    }
  }

  const readPresentation = (pts: number, b: Uint8Array): Presentation | null => {
    if (b.length < 11) return null
    const width = word(b, 0)
    const height = word(b, 2)
    if (!validSize(width, height) || ![0, 0x40, 0x80].includes(b[7]!)) return null
    const placements: Placement[] = []
    let i = 11
    for (let n = 0; n < b[10]!; n++) {
      if (i + 8 > b.length) return null
      const p: Placement = { id: word(b, i), window: b[i + 2]!, x: word(b, i + 4), y: word(b, i + 6) }
      const cropped = b[i + 3]! & 0x80
      i += 8
      if (cropped) {
        if (i + 8 > b.length) return null
        p.crop = rect(b, i)
        i += 8
      }
      placements.push(p)
    }
    // Normal and acquisition point sets may reuse cached objects. An epoch starts fresh.
    if (b[7] === 0x80) reset()
    const update = b[8]! & 0x80
    return { pts, width, height, palette: b[9]!, placements: update && !placements.length ? previous : placements }
  }

  const compose = ({ pts, width, height, placements, palette }: Presentation): PgsDisplaySet => {
    const set: PgsDisplaySet = { pts, width, height, compositions: [] }
    const entries = palettes.get(palette)
    if (!entries || !placements.length) return set
    const table = colors(entries, height)
    let remaining = 4096 * 4096
    for (const p of placements) {
      const object = objects.get(p.id)
      if (!object || !('pixels' in object)) continue
      const win = windows.get(p.window) ?? { x: 0, y: 0, width, height }
      const crop = p.crop ?? { x: 0, y: 0, width: object.width, height: object.height }
      // The crop is in object coordinates. Clip its destination to the window and video.
      const x = Math.max(p.x, win.x)
      const y = Math.max(p.y, win.y)
      const sx = crop.x + x - p.x
      const sy = crop.y + y - p.y
      const w = Math.min(width - x, win.x + win.width - x, p.x + crop.width - x, object.width - sx)
      const h = Math.min(height - y, win.y + win.height - y, p.y + crop.height - y, object.height - sy)
      if (w <= 0 || h <= 0 || w * h > remaining) continue
      remaining -= w * h
      const out = new Uint32Array(w * h)
      for (let row = 0; row < h; row++) {
        const start = (sy + row) * object.width + sx
        for (let col = 0; col < w; col++) out[row * w + col] = table[object.pixels[start + col]!]!
      }
      set.compositions.push({ x, y, width: w, height: h, rgba: new Uint8ClampedArray(out.buffer) })
    }
    return set
  }

  const pushPacket = (ptsSeconds: number, packet: Uint8Array): PgsDisplaySet | null => {
    if (!Number.isFinite(ptsSeconds)) return null
    let result: PgsDisplaySet | null = null
    for (let i = 0; i + 3 <= packet.length;) {
      const type = packet[i]!
      const end = i + 3 + word(packet, i + 1)
      if (end > packet.length) break
      const b = packet.subarray(i + 3, end)
      i = end
      if (type === PCS) {
        current = readPresentation(ptsSeconds, b)
      } else if (type === PDS && b.length >= 2 && (b.length - 2) % 5 === 0) {
        const palette = palettes.get(b[0]!) ?? new Map<number, Uint8Array>()
        for (let j = 2; j < b.length; j += 5) palette.set(b[j]!, new Uint8Array(b.subarray(j + 1, j + 5)))
        palettes.set(b[0]!, palette)
      } else if (type === ODS) {
        readObject(b)
      } else if (type === WDS && b.length === 1 + 9 * b[0]!) {
        windows.clear()
        for (let j = 1; j < b.length; j += 9) {
          const win = rect(b, j + 1)
          if (validSize(win.width, win.height)) windows.set(b[j]!, win)
        }
      } else if (type === END && !b.length && current) {
        result = compose(current)
        previous = current.placements
        current = null
      }
    }
    return result
  }

  return { pushPacket, reset }
}

export const parseSupFile = (bytes: Uint8Array): PgsDisplaySet[] => {
  const { pushPacket } = createPgsPacketParser()
  const sets: PgsDisplaySet[] = []
  let remaining = 1024 ** 3
  for (let i = 0; i + 13 <= bytes.length;) {
    if (bytes[i] !== 0x50 || bytes[i + 1] !== 0x47) {
      i++
      continue
    }
    const end = i + 13 + word(bytes, i + 11)
    if (end > bytes.length) break
    const pts = (word(bytes, i + 2) * 65536 + word(bytes, i + 4)) / 90_000
    const set = pushPacket(pts, bytes.subarray(i + 10, end))
    if (set) {
      // Bound repeated references, including the overhead of many tiny bitmaps.
      for (const c of set.compositions) remaining -= c.rgba.byteLength + 256
      if (remaining < 0 || sets.length >= 100_000) break
      sets.push(set)
    }
    i = end
  }
  return sets.sort((a, b) => a.pts - b.pts)
}

/** Last presentation at or before the playback time, including explicit clears. */
export const findPgsDisplaySet = (sets: readonly PgsDisplaySet[], timeSeconds: number): number => {
  let lo = 0
  let hi = sets.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (sets[mid]!.pts <= timeSeconds) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}
