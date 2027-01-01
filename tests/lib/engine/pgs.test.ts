import { describe, expect, it } from 'vite-plus/test'

import { createPgsPacketParser, findPgsDisplaySet, parseSupFile } from '../../../src/lib/engine/pgs'

const be = (n: number) => [(n >>> 8) & 255, n & 255]
const packet = (...parts: number[][]) => new Uint8Array(parts.flat())
const segment = (type: number, data: number[]) => [type, ...be(data.length), ...data]
const sup = (ticks: number, ...segments: number[][]) =>
  segments.flatMap((s) => [0x50, 0x47, ...be(ticks >>> 16), ...be(ticks), 1, 2, 3, 4, ...s])

const place = (id = 300, x = 350, y = 400, crop: number[] = []) =>
  [...be(id), 2, crop.length ? 0x80 : 0, ...be(x), ...be(y), ...crop.flatMap(be)]
const pcs = (objects = [place()], { width = 1920, height = 1080, state = 0, update = false, palette = 7 } = {}) =>
  segment(0x16, [...be(width), ...be(height), 0x10, 0, 1, state, update ? 0x80 : 0, palette, objects.length, ...objects.flat()])
const wds = (x: number, y: number, w: number, h: number) => segment(0x17, [1, 2, ...[x, y, w, h].flatMap(be)])
const pds = segment(0x14, [7, 0, 1, 235, 128, 128, 255, 2, 16, 128, 128, 127])
const ods = (w: number, h: number, data: number[], id = 300, flags = 0xc0, size = data.length + 4) =>
  segment(0x15, [...be(id), 3, flags, size >>> 16, ...be(size), ...be(w), ...be(h), ...data])
const fragment = (flags: number, data: number[], version = 3) => segment(0x15, [...be(300), version, flags, ...data])
const end = segment(0x80, [])
const single = ods(1, 1, [1, 0, 0])
const white = [255, 255, 255, 255]
const black = [0, 0, 0, 127]
const clear = [0, 0, 0, 0]
const render = (...segments: number[][]) => parseSupFile(packet(sup(0, ...segments, end)))[0]!.compositions

describe('parseSupFile', () => {
  it('uses unsigned 90 kHz presentation times, ignores DTS and commits only at END', () => {
    const bytes = packet([9], sup(135_000, pcs(), pds, single), sup(0, end), sup(0xffffffff, pcs([]), end), sup(0, pcs()))
    const sets = parseSupFile(bytes.subarray(1))
    expect(sets).toEqual([
      { pts: 1.5, width: 1920, height: 1080, compositions: [
        { x: 350, y: 400, width: 1, height: 1, rgba: new Uint8ClampedArray(white) },
      ] },
      { pts: 0xffffffff / 90_000, width: 1920, height: 1080, compositions: [] },
    ])
  })

  it('selects BT.601 below 720 lines and BT.709 from 720, clamps and preserves alpha', () => {
    const palette = segment(0x14, [7, 0, 1, 128, 180, 75, 81, 2, 235, 255, 0, 255])
    const pixels = (height: number) => [...render(pcs([place()], { height }), palette, ods(3, 1, [1, 2, 3, 0, 0]))[0]!.rgba]
    expect(pixels(719)).toEqual([213, 109, 23, 81, 255, 202, 0, 255, ...clear])
    expect(pixels(720)).toEqual([224, 114, 18, 81, 255, 215, 0, 255, ...clear])
  })

  it('decodes literal indices, short and long runs, zero counts and row boundaries', () => {
    const rle = [
      2, 0, 2, 0, 0x83, 1, 0, 0x41, 1, 0, 0,
      0, 0x40, 0, 0, 0xc0, 0, 1, 0, 0xc1, 7, 2, 0, 0,
    ]
    const rgba = render(pcs(), pds, ods(263, 2, rle))[0]!.rgba
    expect([...rgba]).toEqual([black, clear, clear, white, white, white, ...Array(257).fill(clear), ...Array(263).fill(black)].flat())
  })

  it('uses palette index zero for zero runs and accepts a full final row without EOL', () => {
    const zero = segment(0x14, [7, 1, 0, 235, 128, 128, 255])
    expect([...render(pcs(), zero, ods(2, 1, [0, 2]))[0]!.rgba]).toEqual([...white, ...white])
  })

  it('crops in source coordinates and clips destinations to the window and frame', () => {
    const objects = [place(300, 8, 9, [1, 1, 3, 1]), place(301, 11, 10)]
    const image = ods(4, 2, [1, 1, 1, 1, 0, 0, 2, 2, 1, 2, 0, 0])
    const other = ods(2, 2, [2, 1, 0, 0, 1, 2, 0, 0], 301)
    expect(render(pcs(objects, { width: 12, height: 11 }), wds(9, 9, 6, 6), pds, image, other)).toEqual([
      { x: 9, y: 9, width: 2, height: 1, rgba: new Uint8ClampedArray([...white, ...black]) },
      { x: 11, y: 10, width: 1, height: 1, rgba: new Uint8ClampedArray(black) },
    ])
  })

  it('keeps complete sets before a truncated tail and skips junk and unknown segments', () => {
    const bytes = packet([1, 2], sup(0, pcs(), segment(0x90, [1]), pds, single, end))
    for (let i = 0; i < bytes.length; i++) expect(parseSupFile(bytes.subarray(0, i))).toEqual([])
    expect(parseSupFile(packet([...bytes], sup(1, pcs()).slice(0, -1)))).toHaveLength(1)
    expect(parseSupFile(bytes)[0]!.compositions).toHaveLength(1)
  })
})

describe('createPgsPacketParser', () => {
  it('assembles a run split over three fragments across packets and consumes END once', () => {
    const { pushPacket } = createPgsPacketParser()
    const first = packet(pcs(), pds, ods(3, 1, [0], 300, 0x80, 10))
    expect(pushPacket(1.25, first)).toBeNull()
    first.fill(0)
    expect(pushPacket(2, packet(fragment(0, [0xc0, 3])))).toBeNull()
    const set = pushPacket(3, packet(fragment(0x40, [1, 0, 0]), end))!
    expect(set.pts).toBe(1.25)
    expect([...set.compositions[0]!.rgba]).toEqual([...white, ...white, ...white])
    expect(pushPacket(4, packet(end))).toBeNull()
  })

  it('reads all 24 length bits for objects larger than a segment', () => {
    const half = Array(128).fill([...Array(256).fill(1), 0, 0]).flat()
    const first = ods(256, 256, half, 300, 0x80, 4 + 2 * half.length)
    const image = render(pcs(), pds, first, fragment(0x40, half))[0]!
    expect(image.rgba).toHaveLength(256 * 256 * 4)
    expect(image.rgba.every((v) => v === 255)).toBe(true)
  })

  it('applies sparse palette changes to the last placements without changing earlier sets', () => {
    const { pushPacket } = createPgsPacketParser()
    const first = pushPacket(0, packet(pcs(), pds, ods(2, 1, [1, 2, 0, 0]), end))!
    const patch = segment(0x14, [7, 1, 1, 235, 128, 128, 99])
    const next = pushPacket(1, packet(pcs([], { update: true }), patch, end))!
    expect([...next.compositions[0]!.rgba]).toEqual([255, 255, 255, 99, ...black])
    expect([...first.compositions[0]!.rgba]).toEqual([...white, ...black])
    expect(pushPacket(2, packet(pcs([place()], { palette: 8 }), end))!.compositions).toEqual([])
    expect(pushPacket(3, packet(pcs([]), end))!.compositions).toEqual([])
    expect(pushPacket(4, packet(pcs([], { update: true }), end))!.compositions).toEqual([])
  })

  it('reuses definitions until epoch start and resets pending and committed state on seek', () => {
    const { pushPacket, reset } = createPgsPacketParser()
    pushPacket(0, packet(pcs(), pds, single, end))
    expect(pushPacket(1, packet(pcs([place()], { state: 0x40 }), end))!.compositions).toHaveLength(1)
    expect(pushPacket(2, packet(pcs([place()], { state: 0x80 }), end))!.compositions).toEqual([])
    pushPacket(3, packet(pcs(), pds, single))
    reset()
    expect(pushPacket(4, packet(end))).toBeNull()
    expect(pushPacket(5, packet(pcs(), end))!.compositions).toEqual([])
  })

  it('rejects incomplete, mismatched and overflowing fragments', () => {
    const first = ods(1, 1, [1], 300, 0x80, 7)
    const last = fragment(0x40, [0, 0])
    for (const parts of [
      [last], [first], [first, fragment(0x40, [0, 0], 4)],
      [first, fragment(0x40, [0])], [first, fragment(0, [1, 2, 3]), last],
    ]) {
      expect(render(pcs(), pds, ...parts)).toEqual([])
    }
  })

  it('discards invalid sizes and malformed segment bodies and recovers on the next presentation', () => {
    const { pushPacket } = createPgsPacketParser()
    for (const invalid of [
      pcs([], { width: 4097 }), pcs([], { height: 0 }), pcs([], { state: 0xc0 }),
      pcs([place().slice(0, 5)]), pcs([place(1, 2, 3, [1])]),
    ]) {
      expect(pushPacket(0, packet(invalid, end))).toBeNull()
    }
    expect(pushPacket(0, packet([0x16, 0xff, 0xff, 0]))).toBeNull()
    const bad = [segment(0x14, [7, 1, 2]), segment(0x15, [1]), segment(0x17, [1, 2])]
    expect(pushPacket(1, packet(pcs(), pds, ...bad, single, end))!.compositions).toHaveLength(1)
    for (const invalid of [ods(1, 4097, [1]), ods(0, 1, [1]), ods(1, 1, [1], 300, 0xc0, 0xffffff)]) {
      expect(render(pcs(), pds, invalid)).toEqual([])
    }
    for (const rle of [[0], [0, 0x40], [0, 0x81], [0, 0xc1, 1], [0, 0x3f], [0, 0xff, 255, 1], [1, 1]]) {
      expect(render(pcs(), pds, ods(1, 1, rle))).toEqual([])
    }
  })
})

describe('findPgsDisplaySet', () => {
  it('finds the last set at a timestamp including clears, or -1 before playback', () => {
    const sets = parseSupFile(packet(sup(90_000, pcs(), pds, single, end), sup(180_000, pcs(), end, pcs([]), end)))
    expect(findPgsDisplaySet([], 1)).toBe(-1)
    expect([0, 1, 1.99, 2, 50].map((t) => findPgsDisplaySet(sets, t))).toEqual([-1, 0, 0, 2, 2])
    expect(sets[2]!.compositions).toEqual([])
  })
})
