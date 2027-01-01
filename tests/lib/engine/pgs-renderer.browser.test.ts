import { afterEach, describe, expect, it } from 'vite-plus/test'

import { createPgsSubtitleRenderer } from '../../../src/lib/engine/pgs-renderer'
import { captureSnapshot } from '../../../src/lib/engine/snapshot'
import { cornersVideo, FILE, photoOf } from '../react/picture.fixture'

const be16 = (n: number) => [(n >>> 8) & 0xff, n & 0xff]
const be32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
const seg = (type: number, payload: number[]) => [type, ...be16(payload.length), ...payload]
const pg = (ptsSeconds: number, ...segments: number[][]) =>
  segments.flatMap((s) => [0x50, 0x47, ...be32(Math.round(ptsSeconds * 90_000)), 0, 0, 0, 0, ...s])

/** Builds a synthetic 160x90 .sup with a 40x30 opaque red rectangle at (60, 30) from t=0.5s to t=2.0s. */
const buildRedSup = (): Uint8Array => {
  // Y=81, Cr=240, Cb=90 -> pure bright red under BT.601
  const pds = seg(0x14, [0, 0, 1, 81, 240, 90, 255])
  const rleRow = [0, 0x80 | 40, 1, 0, 0]
  const rle = Array.from({ length: 30 }, () => rleRow).flat()
  const dataLen = rle.length + 4
  const ods = seg(0x15, [...be16(0), 0, 0xc0, (dataLen >>> 16) & 0xff, ...be16(dataLen), ...be16(40), ...be16(30), ...rle])
  const pcsShow = seg(0x16, [
    ...be16(160), ...be16(90), 0x10, 0, 1, 0x80, 0, 0, 1,
    ...be16(0), 0, 0, ...be16(60), ...be16(30),
  ])
  const pcsClear = seg(0x16, [...be16(160), ...be16(90), 0x10, 0, 2, 0x00, 0, 0, 0])
  const end = seg(0x80, [])
  return new Uint8Array([
    ...pg(0.5, pcsShow, pds, ods, end),
    ...pg(2.0, pcsClear, end),
  ])
}

const pixelAt = (canvas: HTMLCanvasElement, x: number, y: number) => {
  const ctx = canvas.getContext('2d')!
  return [...ctx.getImageData(x, y, 1, 1).data]
}

const added: HTMLElement[] = []
afterEach(() => {
  while (added.length) added.pop()!.remove()
})

describe('createPgsSubtitleRenderer', () => {
  it('renders bitmap subtitles on schedule, respects offset, clears, and composites into snapshots', async () => {
    const { video, stop } = await cornersVideo(160, 90, FILE)
    const container = document.createElement('div')
    container.style.cssText = 'position: fixed; width: 160px; height: 90px;'
    document.body.append(container)
    added.push(container)

    const renderer = createPgsSubtitleRenderer({ video, container })
    try {
      const sup = buildRedSup()
      renderer.loadSup(sup)

      // Seek to t=1.0s (inside 0.5..2.0s display set).
      video.currentTime = 1.0
      video.dispatchEvent(new Event('seeked'))
      await expect.poll(() => pixelAt(renderer.canvas, 80, 45)[3], { timeout: 5_000 }).toBe(255)
      const [r, g, b, a] = pixelAt(renderer.canvas, 80, 45)
      expect(r).toBeGreaterThan(200)
      expect(g).toBeLessThan(40)
      expect(b).toBeLessThan(40)
      expect(a).toBe(255)
      expect(pixelAt(renderer.canvas, 10, 10)[3]).toBe(0)

      // Verify snapshot compositing includes the PGS canvas.
      const shot = await captureSnapshot({ video, subtitleContainer: container, includeSubtitles: true })
      const bitmap = await createImageBitmap(shot)
      const photo = photoOf(bitmap, bitmap.width, bitmap.height)
      expect(photo.at(80, 45)).toBe('red')

      // Shift offset by +1.0s -> t=1.0s is now before 1.5s, so canvas clears.
      renderer.setOffset(1.0)
      await expect.poll(() => pixelAt(renderer.canvas, 80, 45)[3], { timeout: 2_000 }).toBe(0)

      // Seek to t=1.8s -> with +1.0s offset, media-minus-offset is 0.8s (visible again).
      video.currentTime = 1.8
      video.dispatchEvent(new Event('seeked'))
      await expect.poll(() => pixelAt(renderer.canvas, 80, 45)[3], { timeout: 2_000 }).toBe(255)

      // Seek to t=3.2s -> past clear at 2.0 + 1.0 = 3.0s.
      video.currentTime = 3.2
      video.dispatchEvent(new Event('seeked'))
      await expect.poll(() => pixelAt(renderer.canvas, 80, 45)[3], { timeout: 2_000 }).toBe(0)
    } finally {
      renderer.destroy()
      stop()
    }
  })

  it('falls back to main-thread parsing when the worker fails to start', async () => {
    const { video, stop } = await cornersVideo(160, 90, FILE)
    const container = document.createElement('div')
    container.style.cssText = 'position: fixed; width: 160px; height: 90px;'
    document.body.append(container)
    added.push(container)

    const renderer = createPgsSubtitleRenderer({
      video,
      container,
      workerUrl: "data:text/javascript,throw new Error('fail')",
    })
    try {
      renderer.loadSup(buildRedSup())
      video.currentTime = 1.0
      video.dispatchEvent(new Event('seeked'))
      await expect.poll(() => pixelAt(renderer.canvas, 80, 45)[3], { timeout: 5_000 }).toBe(255)
      const [r, g, b, a] = pixelAt(renderer.canvas, 80, 45)
      expect(r).toBeGreaterThan(200)
      expect(g).toBeLessThan(40)
      expect(b).toBeLessThan(40)
      expect(a).toBe(255)
    } finally {
      renderer.destroy()
      stop()
    }
  })
})
