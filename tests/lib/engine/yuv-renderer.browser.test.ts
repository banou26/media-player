import { expect, it } from 'vite-plus/test'
import type { DecodedVideoFrame, Remuxer, ReadVideoResult } from 'libav-wasm'
import { createSoftwareVideo } from '../../../src/lib/engine/software-video'
import { createYuvRenderer } from '../../../src/lib/engine/yuv-renderer'

const picture = (bitDepth: 8 | 10, chromaSubsampling: '420' | '422' | '444'): DecodedVideoFrame => {
  const bytes = bitDepth === 10 ? 2 : 1
  const plane = (sample: number) => bitDepth === 10
    ? new Uint8Array(new Uint16Array(16).fill(sample * 4).buffer)
    : new Uint8Array(16).fill(sample)
  const u = plane(128)
  const v = plane(128)
  const chromaStride = chromaSubsampling === '444' ? 4 : 2
  const lastRow = chromaSubsampling === '420' ? 1 : 2
  const redAt = lastRow * chromaStride + chromaStride - 1
  if (bytes === 1) v[redAt] = 240
  else new DataView(v.buffer).setUint16(redAt * bytes, 960, true)
  return {
    bitDepth, chromaSubsampling, y: plane(126), u, v, yStride: 4 * bytes,
    uStride: chromaStride * bytes, vStride: chromaStride * bytes,
    width: 4, height: 3, colorRange: 'limited', colorMatrix: 'bt709',
    colorTransfer: 'unknown', colorPrimaries: 'unknown', generation: 0, durationMs: 42, ptsMs: 0,
  }
}

const read = (canvas: HTMLCanvasElement) => {
  const ctx = document.createElement('canvas').getContext('2d')!
  ctx.drawImage(canvas, 0, 0)
  return [...ctx.getImageData(0, 0, 4, 3).data]
}

it('matches 2D and integer WebGL2 sampling through depth, chroma and matrix changes', () => {
  const gpu = Object.assign(document.createElement('canvas'), { width: 4, height: 3 })
  const cpu = gpu.cloneNode() as HTMLCanvasElement
  cpu.getContext('2d')
  const renderers = [createYuvRenderer(cpu), createYuvRenderer(gpu)]
  try {
    expect(gpu.getContext('webgl2')).toBeTruthy()
    for (const depth of [8, 10] as const) {
      for (const chroma of ['420', '422', '444'] as const) {
        const frame = picture(depth, chroma)
        for (const colorMatrix of ['bt709', 'smpte170m', 'bt470bg', 'bt2020nc']) {
          for (const colorRange of ['full', 'limited'] as const) {
            for (const renderer of renderers) renderer.draw({ ...frame, colorMatrix, colorRange })
            const actual = read(gpu), expected = read(cpu)
            expect(actual[0]).toBeGreaterThan(120)
            expect(actual[44]).toBe(255)
            expect(actual[40]).toBe(chroma === '444' ? actual[0] : 255)
            expect(actual.every((value, i) => Math.abs(value - expected[i]) <= 1)).toBe(true)
          }
        }
      }
    }
  } finally { renderers.forEach(renderer => renderer.destroy()) }
})

it('restores the paused picture after WebGL context loss', async () => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 4, height: 3 })
  const renderer = createYuvRenderer(canvas)
  try {
    const extension = canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')
    if (!extension) return
    renderer.draw(picture(10, '420'))
    const before = read(canvas)
    const lost = new Promise(resolve => canvas.addEventListener('webglcontextlost', resolve, { once: true }))
    extension.loseContext()
    await lost
    // Restoration is allowed after dispatch of the cancellable loss event.
    await new Promise(resolve => setTimeout(resolve, 0))
    const restored = new Promise(resolve => canvas.addEventListener('webglcontextrestored', resolve, { once: true }))
    extension.restoreContext()
    await restored
    expect(read(canvas)).toEqual(before)
  } finally { renderer.destroy() }
})

it('bounds decoded pictures, drains each blocked reader and ignores a late batch across a seek', async () => {
  const video = document.createElement('video')
  const subtitles = document.createElement('div')
  const stage = document.createElement('div')
  stage.append(video, subtitles)
  const requests: number[] = []
  let wakeups = 0
  const old = Promise.withResolvers<ReadVideoResult>()
  const batch = (generation: number, count: number, backpressure = false): ReadVideoResult => ({
    frames: Array.from({ length: count }, (_, i) => ({
      ...picture(8, '420'), generation, ptsMs: generation * 1000 + i * 42,
    })),
    generation, backpressure, finished: false, cancelled: false,
  })
  const readVideo: Remuxer['readVideo'] = async ({ maxFrames = 1 } = {}) => {
    requests.push(maxFrames)
    if (requests.length === 1) return old.promise
    if (requests.length === 2) return batch(1, 0, true)
    return batch(1, maxFrames)
  }
  const info = { ...picture(8, '420'), sarNum: 1, sarDen: 1, duration: 8, codec: 'h264', fps: 24 }
  const driver = createSoftwareVideo(video, subtitles, info, { readVideo }, () => { wakeups++ }, error => { throw error })
  const canvas = stage.querySelector('canvas')!
  try {
    driver.start(0)
    driver.invalidate()
    driver.start(1)
    await expect.poll(() => driver.needsAudio).toBe(true)
    expect(wakeups).toBe(1)
    driver.audioRead(false)
    await expect.poll(() => canvas.dataset.ptsMs).toBe('1000')
    old.resolve(batch(0, 5))
    await old.promise
    await Promise.resolve()
    for (let i = 0; i < 50; i++) driver.tick()
    expect(canvas.dataset.ptsMs).toBe('1000')
    expect(requests).toEqual([5, 5, 5])
    // An unusually large GOP can fill libav's packet queue before a
    // single audio fragment is available to advance the master clock.
    driver.audioRead(true)
    driver.tick()
    await expect.poll(() => wakeups).toBe(2)
    expect(requests[3]).toBeLessThanOrEqual(5)
    driver.audioRead(true)
    driver.tick()
    await expect.poll(() => wakeups).toBe(3)
    expect(driver.audioBlocked).toBe(false)
  } finally {
    driver.destroy()
    expect(stage.querySelector('canvas')).toBeNull()
  }
})
