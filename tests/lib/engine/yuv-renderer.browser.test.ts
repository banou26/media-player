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
    colorTransfer: 'unknown', colorPrimaries: 'unknown', sarNum: 1, sarDen: 1, generation: 0, durationMs: 42, ptsMs: 0, afterGap: false,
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

it.each([
  ['narrower, as an American DVD in 4:3', 64],
  ['wider, as a European one in 16:9', 102],
])('shows every column alike of a film whose pixels are %s', (_, width) => {
  const gpu = Object.assign(document.createElement('canvas'), { width, height: 3 })
  const cpu = gpu.cloneNode() as HTMLCanvasElement
  cpu.getContext('2d')
  const gray = new Uint8Array(36 * 3).fill(128)
  const frame = { ...picture(8, '422'), width: 72, u: gray, v: gray, yStride: 72, uStride: 36, vStride: 36 }
  const ctx = Object.assign(document.createElement('canvas'), { width }).getContext('2d', { willReadFrequently: true })!
  for (const canvas of [gpu, cpu]) {
    const renderer = createYuvRenderer(canvas)
    try {
      for (let line = 2; line < 70; line++) {
        renderer.draw({ ...frame, y: Uint8Array.from({ length: 72 * 3 }, (_, i) => i % 72 === line ? 235 : 16) })
        ctx.drawImage(canvas, 0, 0)
        const { data } = ctx.getImageData(0, 1, width, 1)
        const light = data.reduce((sum, value, i) => i % 4 ? sum : sum + value / 255, 0)
        expect(light / (width / 72), `a white line in column ${line}`).toBeGreaterThan(0.8)
        expect(light / (width / 72), `a white line in column ${line}`).toBeLessThan(1.2)
      }
    } finally { renderer.destroy() }
  }
})

it('takes untagged widescreen 720p for HD, as browsers do', () => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 4, height: 3 })
  canvas.getContext('2d')
  const renderer = createYuvRenderer(canvas)
  const shown = (width: number, height: number) => {
    const chroma = (value: number) => new Uint8Array(width * height / 4).fill(value)
    renderer.draw({
      ...picture(8, '420'), width, height, colorMatrix: 'unknown',
      y: new Uint8Array(width * height).fill(80), u: chroma(112), v: chroma(198), yStride: width, uStride: width / 2, vStride: width / 2,
    })
    return read(canvas).slice(0, 3)
  }
  try {
    // one red, read with the matrix of BT.709 and of BT.601
    expect(shown(1280, 536)).toEqual([200, 41, 41])
    expect(shown(720, 576)).toEqual([186, 24, 42])
  } finally { renderer.destroy() }
})

const solid10 = (yValue: number, uValue: number, vValue: number, overrides: Partial<DecodedVideoFrame>): DecodedVideoFrame => {
  const fill = (count: number, value: number) => new Uint8Array(new Uint16Array(count).fill(value).buffer)
  return {
    bitDepth: 10, chromaSubsampling: '420',
    y: fill(16, yValue), u: fill(4, uValue), v: fill(4, vValue),
    yStride: 8, uStride: 4, vStride: 4,
    width: 4, height: 3, colorRange: 'limited', colorMatrix: 'bt2020nc',
    colorTransfer: 'unknown', colorPrimaries: 'unknown', sarNum: 1, sarDen: 1, generation: 0, durationMs: 42, ptsMs: 0, afterGap: false,
    ...overrides,
  }
}

it('tone-maps PQ and HLG HDR to SDR identically on WebGL2 and 2D without changing SDR', () => {
  const gpu = Object.assign(document.createElement('canvas'), { width: 4, height: 3 })
  const cpu = gpu.cloneNode() as HTMLCanvasElement
  cpu.getContext('2d')
  const renderers = [createYuvRenderer(cpu), createYuvRenderer(gpu)]
  const drawBoth = (frame: DecodedVideoFrame) => {
    for (const renderer of renderers) renderer.draw(frame)
    const actual = read(gpu), expected = read(cpu)
    expect(actual.every((value, i) => Math.abs(value - expected[i]) <= 1)).toBe(true)
    return actual
  }
  try {
    expect(gpu.getContext('webgl2')).toBeTruthy()
    const pq = { colorMatrix: 'bt2020nc', colorTransfer: 'smpte2084', colorPrimaries: 'bt2020' }
    expect(drawBoth(solid10(64, 512, 512, pq))[0]).toBeLessThanOrEqual(1)
    const pq100 = drawBoth(solid10(509, 512, 512, pq))[0]
    expect(pq100).toBeGreaterThanOrEqual(182)
    expect(pq100).toBeLessThanOrEqual(190)
    const pq203 = drawBoth(solid10(573, 512, 512, pq))[0]
    expect(pq203).toBeGreaterThanOrEqual(225)
    expect(pq203).toBeLessThanOrEqual(233)
    expect(drawBoth(solid10(723, 512, 512, pq))[0]).toBeGreaterThanOrEqual(253)
    expect(drawBoth(solid10(855, 512, 512, pq))[0]).toBeGreaterThanOrEqual(253)

    const pqRed2020 = drawBoth(solid10(480, 460, 620, pq))
    const pqRedUnknown = drawBoth(solid10(480, 460, 620, { ...pq, colorPrimaries: 'unknown' }))
    const pqRed709 = drawBoth(solid10(480, 460, 620, { ...pq, colorPrimaries: 'bt709' }))
    expect(Math.abs(pqRedUnknown[0] - pqRed2020[0])).toBeLessThanOrEqual(1)
    expect(pqRed2020[0]).toBeGreaterThan(pqRed709[0])
    expect(pqRed2020[0]).toBeGreaterThan(100)
    expect(pqRed2020[1]).toBeLessThan(pqRed2020[0])
    expect(pqRed2020[2]).toBeLessThan(pqRed2020[0])

    const hlg = { colorMatrix: 'bt2020nc', colorTransfer: 'arib-std-b67', colorPrimaries: 'bt2020' }
    expect(drawBoth(solid10(64, 512, 512, hlg))[0]).toBeLessThanOrEqual(1)
    const hlg50 = drawBoth(solid10(502, 512, 512, hlg))[0]
    expect(hlg50).toBeGreaterThanOrEqual(132)
    expect(hlg50).toBeLessThanOrEqual(142)
    const hlg75 = drawBoth(solid10(721, 512, 512, hlg))[0]
    expect(hlg75).toBeGreaterThanOrEqual(225)
    expect(hlg75).toBeLessThanOrEqual(233)
    expect(drawBoth(solid10(940, 512, 512, hlg))[0]).toBeGreaterThanOrEqual(253)

    const sdrBase = drawBoth(solid10(573, 512, 512, { colorMatrix: 'bt709', colorTransfer: 'unknown', colorPrimaries: 'unknown' }))
    const sdr709 = drawBoth(solid10(573, 512, 512, { colorMatrix: 'bt709', colorTransfer: 'bt709', colorPrimaries: 'bt709' }))
    const sdrWcgGray = drawBoth(solid10(573, 512, 512, { colorMatrix: 'bt2020nc', colorTransfer: 'bt709', colorPrimaries: 'bt2020' }))
    expect(sdr709).toEqual(sdrBase)
    expect(sdrBase[0]).toBeGreaterThanOrEqual(147)
    expect(sdrBase[0]).toBeLessThanOrEqual(149)
    expect(Math.abs(sdrWcgGray[0] - sdrBase[0])).toBeLessThanOrEqual(1)

    const sdrWcgRed = drawBoth(solid10(480, 460, 620, { colorMatrix: 'bt2020nc', colorTransfer: 'bt709', colorPrimaries: 'bt2020' }))
    const sdr709Red = drawBoth(solid10(480, 460, 620, { colorMatrix: 'bt2020nc', colorTransfer: 'bt709', colorPrimaries: 'bt709' }))
    expect(sdrWcgRed[0]).toBeGreaterThan(sdr709Red[0])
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

it('asks a decoder that has no picture yet again at once, and one whose read failed with the next tick', async () => {
  const video = document.createElement('video')
  const subtitles = document.createElement('div')
  document.createElement('div').append(video, subtitles)
  let requests = 0
  // it has none until the tenth request, and the read fails in the fifth. The end keeps a loop that spins short
  const readVideo: Remuxer['readVideo'] = async () => ({
    frames: [], generation: 0, backpressure: false, cancelled: ++requests === 5, finished: requests === 10, pts: 0, offset: 0,
  })
  const info = { ...picture(8, '420'), sarNum: 1, sarDen: 1, rotation: 0 as const, duration: 8, codec: 'h264', fps: 24 }
  const driver = createSoftwareVideo(video, subtitles, info, { readVideo }, () => {}, () => {}, error => { throw error })
  const settled = () => new Promise(resolve => setTimeout(resolve, 50))
  try {
    driver.start(0)
    await settled()
    expect(requests).toBe(5)
    driver.tick()
    await settled()
    expect(requests).toBe(10)
  } finally { driver.destroy() }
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
    generation, backpressure, finished: false, cancelled: false, pts: 0, offset: 0,
  })
  const readVideo: Remuxer['readVideo'] = async ({ maxFrames = 1 } = {}) => {
    requests.push(maxFrames)
    if (requests.length === 1) return old.promise
    if (requests.length === 2) return batch(1, 0, true)
    return batch(1, maxFrames)
  }
  const info = { ...picture(8, '420'), duration: 8, codec: 'h264', fps: 24, rotation: 0 as const }
  const driver = createSoftwareVideo(video, subtitles, info, { readVideo }, () => { wakeups++ }, () => {}, error => { throw error })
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
    // the reader of the sound goes on once a picture made room for it, and none is dropped for that
    driver.audioRead(true)
    await expect.poll(() => wakeups).toBe(2)
    expect(driver.audioBlocked).toBe(false)
    driver.audioRead(true)
    for (let i = 0; i < 50; i++) driver.tick()
    expect(requests).toEqual([5, 5, 5, 1])
    expect(driver.audioBlocked).toBe(true)
  } finally {
    driver.destroy()
    expect(stage.querySelector('canvas')).toBeNull()
  }
})
