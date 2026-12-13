import { readFileSync } from 'node:fs'

import { afterEach, beforeAll, expect, it, vi } from 'vite-plus/test'

import { attachFlyHigh } from '../../../src/lib/flyhigh'
import init, { FhEngine, FhPacer } from '../../../src/lib/flyhigh/vendor/flyhigh_web.js'

const presenter = vi.hoisted(() => ({ present: vi.fn(), unconfigure: vi.fn(), ready: vi.fn() }))
vi.mock(import('../../../src/lib/flyhigh/vendor/adapters.js'), async original => ({
  ...await original(),
  CanvasPresenter: class {
    constructor() { presenter.ready() }
    ctx = { unconfigure: presenter.unconfigure } as unknown as GPUCanvasContext
    present = presenter.present
  },
}))

// The real WebAssembly scheduler decides which pictures to present. Only GPU operations are faked.
beforeAll(async () => {
  await init({ module_or_path: readFileSync(new URL('../../../vendor/flyhigh/flyhigh_web_bg.wasm', import.meta.url)) })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

const setup = (supported = true) => {
  let now = 1_000, pts = 0, presentedFrames = 0
  let next: VideoFrameRequestCallback | undefined
  let tick: FrameRequestCallback | undefined
  const ownerDocument = Object.assign(new EventTarget(), { hidden: false, pictureInPictureElement: null as object | null })
  const video = Object.assign(new EventTarget(), {
    ownerDocument, paused: false, seeking: false, ended: false, playbackRate: 1,
    videoWidth: 3840, videoHeight: 2160,
    requestVideoFrameCallback: (callback: VideoFrameRequestCallback) => { next = callback; return 1 },
    cancelVideoFrameCallback: () => { next = undefined },
  })
  const canvas = { width: 0, height: 0, hidden: true }
  const lost = Promise.withResolvers<GPUDeviceLostInfo>()
  const device = Object.assign(new EventTarget(), {
    lost: lost.promise, destroy: vi.fn(), queue: { onSubmittedWorkDone: vi.fn() },
  })
  const stream = {
    free: vi.fn(), warmUp: vi.fn(), reset: vi.fn(),
    inputTexture: () => ({ width: video.videoWidth, height: video.videoHeight }),
    nextInput: (recent: number[]) => ((recent.at(-1) ?? -1) + 1) % 12,
    pushVideo: vi.fn(), classify: vi.fn(async () => ({ kind: 'motion', motion: 20 })),
    pushTimed: vi.fn(() => ({})), pushIdle: vi.fn(() => ({})), push: vi.fn(() => ({})),
    generateTimed: vi.fn(() => ({ written: true })), generate: vi.fn(() => true),
  }
  const engine = {
    kernelSource: (name: string) => name === 'blendmix' ? { code: 'shader', entry: 'main' } : null,
    device: () => device, loadModel: () => ({ free: vi.fn() }), stream: () => stream, free: vi.fn(),
  }
  const create = vi.spyOn(FhEngine, 'create').mockResolvedValue(engine as unknown as FhEngine)
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('navigator', { gpu: supported ? {} : undefined })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { tick = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => { tick = undefined })
  const fetchAsset = vi.fn(async () => new Response('{}'))
  vi.stubGlobal('fetch', fetchAsset)

  const draw = (ms: number) => {
    now += ms
    const fn = tick
    tick = undefined
    fn?.(now)
  }
  const send = async (count: number, fps = 30, jitter = 0) => {
    for (let i = 0; i < count; i++) {
      const fn = next
      next = undefined
      fn?.(now, { mediaTime: pts, presentedFrames: ++presentedFrames } as VideoFrameCallbackMetadata)
      pts += 1 / fps
      await new Promise<void>(resolve => setImmediate(resolve))
      const half = 1_000 / fps / video.playbackRate / 2
      draw(half + jitter)
      draw(half - jitter)
    }
  }
  const onStatus = vi.fn()
  const layer = attachFlyHigh({
    video: video as unknown as HTMLVideoElement, canvas: canvas as HTMLCanvasElement,
    wasmUrl: '/engine.wasm', weightsUrl: '/weights.bin', graphUrl: '/graph.json', manifestUrl: '/weights.json', onStatus,
  })
  const begin = async () => {
    await send(9)
    await vi.waitFor(() => expect(presenter.ready).toHaveBeenCalledOnce())
  }
  return {
    video, canvas, onStatus, layer, device, stream, create, lost, send, draw, begin, fetchAsset,
    active: () => !!(next || tick),
  }
}

it('does not allocate WebGPU or load the model for unsupported platforms and 60 fps playback', async () => {
  const unsupported = setup(false)
  expect(unsupported.onStatus).toHaveBeenLastCalledWith('unavailable')
  expect(unsupported.active()).toBe(false)
  unsupported.layer.destroy()
  const { send, layer, create, fetchAsset, canvas, video } = setup()
  await send(32, 59.94)
  video.playbackRate = 2
  video.dispatchEvent(new Event('ratechange'))
  await send(20)
  expect(create).not.toHaveBeenCalled()
  expect(fetchAsset).not.toHaveBeenCalled()
  expect(canvas.hidden).toBe(true)
  layer.destroy()
})

it('uses actual generated pictures, limits UHD textures, and clears a stale overlay on a gap or pause', async () => {
  const { send, begin, layer, video, canvas, stream, draw, onStatus, active, device } = setup()
  try {
    await begin()
    expect(canvas).toMatchObject({ width: 1920, height: 1080, hidden: true })
    await send(5)
    expect(canvas.hidden).toBe(true)
    await send(27)
    expect(presenter.present).toHaveBeenCalledWith({ output: expect.any(Number) })
    expect(canvas.hidden).toBe(false)
    expect(onStatus).toHaveBeenLastCalledWith('interpolating')
    draw(200)
    expect(canvas.hidden).toBe(true)
    expect(onStatus).toHaveBeenLastCalledWith('original')
    await send(32)
    expect(canvas.hidden).toBe(false)
    video.paused = true
    video.dispatchEvent(new Event('pause'))
    expect(canvas.hidden).toBe(true)
    expect(active()).toBe(false)
  } finally { layer.destroy(); layer.destroy() }
  await Promise.resolve()
  expect(presenter.unconfigure).toHaveBeenCalledOnce()
  expect(stream.free).toHaveBeenCalledOnce()
  expect(device.destroy).toHaveBeenCalledOnce()
})

it('drops a pre-seek readback and keeps the low latency 60 fps cap on rate changes', async () => {
  const { send, begin, layer, video, canvas, stream } = setup()
  const options = vi.spyOn(FhPacer.prototype, 'setOptions')
  try {
    await begin()
    await send(32)
    const delayed = Promise.withResolvers<{ kind: string, motion: number }>()
    stream.classify.mockReturnValueOnce(delayed.promise)
    await send(1)
    const pushes = () => [stream.pushTimed, stream.pushIdle, stream.push].reduce((sum, push) => sum + push.mock.calls.length, 0)
    const before = pushes()
    video.seeking = true
    video.dispatchEvent(new Event('seeking'))
    expect(canvas.hidden).toBe(true)
    video.seeking = false
    video.dispatchEvent(new Event('seeked'))
    delayed.resolve({ kind: 'motion', motion: 20 })
    await Promise.resolve()
    expect(pushes()).toBe(before)
    video.playbackRate = 1.25
    video.dispatchEvent(new Event('ratechange'))
    const pacer = options.mock.contexts.at(-1) as FhPacer
    expect(pacer.options()).toMatchObject({ fps_limit: 60, low_latency: true, playback_rate: 1.25 })
    await send(40)
    expect(pushes()).toBeGreaterThan(before)
    video.dispatchEvent(new Event('waiting'))
    expect(canvas.hidden).toBe(true)
    video.dispatchEvent(new Event('playing'))
    layer.onOutput({ type: 'run', pts: 50, from: 50 })
    expect(canvas.hidden).toBe(true)
  } finally { layer.destroy() }
})

it('falls back immediately on device loss and drops any late work after teardown', async () => {
  const { send, begin, layer, canvas, lost, active, onStatus, stream } = setup()
  await begin()
  await send(32)
  expect(canvas.hidden).toBe(false)
  lost.resolve({ reason: 'unknown' } as GPUDeviceLostInfo)
  await Promise.resolve()
  expect(active()).toBe(false)
  expect(canvas.hidden).toBe(true)
  expect(onStatus).toHaveBeenLastCalledWith('unavailable')
  const shown = presenter.present.mock.calls.length
  await send(12)
  expect(presenter.present).toHaveBeenCalledTimes(shown)
  layer.destroy()
  expect(stream.free).toHaveBeenCalledOnce()
})

it('does not configure a canvas after switching away during warmup', async () => {
  const { send, layer, canvas, active, device, stream } = setup()
  const delayed = Promise.withResolvers<void>()
  device.queue.onSubmittedWorkDone.mockReturnValue(delayed.promise)
  await send(9)
  await vi.waitFor(() => expect(stream.warmUp).toHaveBeenCalledOnce())
  layer.destroy()
  delayed.resolve()
  await vi.waitFor(() => expect(stream.free).toHaveBeenCalledOnce())
  expect(presenter.ready).not.toHaveBeenCalled()
  expect(active()).toBe(false)
  expect(canvas.hidden).toBe(true)
})

it('rebuilds after a resize and ignores a rejected readback from the old size', async () => {
  const { send, begin, layer, canvas, video, active, stream, onStatus } = setup()
  try {
    await begin()
    await send(32)
    const delayed = Promise.withResolvers<{ kind: string, motion: number }>()
    stream.classify.mockReturnValueOnce(delayed.promise)
    await send(1)
    video.videoWidth = 1280
    video.videoHeight = 720
    video.dispatchEvent(new Event('resize'))
    expect(canvas.hidden).toBe(true)
    expect(stream.free).not.toHaveBeenCalled()
    delayed.reject(new Error('surface gone'))
    await send(9)
    await vi.waitFor(() => expect(presenter.ready).toHaveBeenCalledTimes(2))
    expect(stream.free).toHaveBeenCalledOnce()
    expect(onStatus).not.toHaveBeenCalledWith('unavailable')
    expect(canvas).toMatchObject({ width: 1280, height: 720, hidden: true })
    await send(32)
    expect(canvas.hidden).toBe(false)
    video.ownerDocument.hidden = true
    video.ownerDocument.dispatchEvent(new Event('visibilitychange'))
    expect(active()).toBe(false)
    expect(canvas.hidden).toBe(true)
    expect(stream.free).toHaveBeenCalledTimes(2)
  } finally { layer.destroy() }
})

it('keeps the original video on a failed model request and can retry with a new layer', async () => {
  const first = setup()
  first.fetchAsset.mockResolvedValueOnce(new Response(null, { status: 404 }))
  await first.send(9)
  await vi.waitFor(() => expect(first.onStatus).toHaveBeenLastCalledWith('unavailable'))
  expect(first.create).not.toHaveBeenCalled()
  expect(first.active()).toBe(false)
  expect(first.canvas.hidden).toBe(true)
  first.layer.destroy()
  const next = setup()
  try {
    await next.begin()
    await next.send(32)
    expect(next.canvas.hidden).toBe(false)
  } finally { next.layer.destroy() }
})

it('suspends for a separate picture-in-picture mirror and resumes from fresh native frames', async () => {
  const { send, begin, layer, canvas, video, active } = setup()
  const doc = video.ownerDocument
  try {
    await begin()
    await send(32)
    expect(canvas.hidden).toBe(false)
    doc.pictureInPictureElement = new EventTarget()
    doc.dispatchEvent(new Event('enterpictureinpicture'))
    video.dispatchEvent(new Event('playing'))
    expect(canvas.hidden).toBe(true)
    expect(active()).toBe(false)
    doc.pictureInPictureElement = null
    doc.dispatchEvent(new Event('leavepictureinpicture'))
    await send(9)
    await vi.waitFor(() => expect(presenter.ready).toHaveBeenCalledTimes(2))
    expect(canvas.hidden).toBe(true)
    await send(32)
    expect(canvas.hidden).toBe(false)
  } finally { layer.destroy() }
})

it('prepares available shaders asynchronously and cancels before allocating the model or stream', async () => {
  const { device, send, stream, layer } = setup()
  const delayed = Promise.withResolvers<void>()
  const compile = vi.fn(() => delayed.promise)
  Object.assign(device, { createShaderModule: () => 'module', createComputePipelineAsync: compile })
  try {
    await send(9)
    await vi.waitFor(() => expect(compile).toHaveBeenCalledWith({ layout: 'auto', compute: { module: 'module', entryPoint: 'main' } }))
    layer.destroy()
    delayed.resolve()
    await vi.waitFor(() => expect(device.destroy).toHaveBeenCalledOnce())
    expect(stream.warmUp).not.toHaveBeenCalled()
  } finally {
    delayed.resolve()
    layer.destroy()
  }
})

it('generates on alternating short and long display intervals without adding any ticks', async () => {
  const { send, begin, layer, draw, canvas } = setup()
  try {
    await begin()
    await send(64, 30, 6)
    expect(presenter.present).toHaveBeenCalledWith({ output: expect.any(Number) })
    expect(presenter.present.mock.calls.length).toBeLessThanOrEqual(128)
    draw(200)
    expect(canvas.hidden).toBe(true)
  } finally { layer.destroy() }
})
