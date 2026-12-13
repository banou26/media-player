import type { FlyHighAssets } from './index'
import type { Picture, Request } from './vendor/adapters.js'

import { CanvasPresenter, CostSampler, pacerDefaults, ReadbackNudge, VideoSource, warmUp } from './vendor/adapters.js'
import init, { FhEngine, FhPacer } from './vendor/flyhigh_web.js'

const read = async (url: string, signal: AbortSignal) => {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`FlyHigh asset returned HTTP ${response.status}`)
  return response
}

// v0.22.0 compiledKernels() for a realtime stream. Chrome can compile these in parallel
// before stream creation. Otherwise synchronous compilation stalls the playing video.
const kernels = [
  'interp', 'luma', 'film', 'pack_maps', 'keep_static_change_tex', 'keep_static_lock', 'skreduce',
  'chcopy', 'warp', 'grad', 'blendmix', 'keep_static_age_tex', 'binary', 'sad', 'age_tiles',
  'tconv', 'fine_a', 'unary', 'keep_static_near', 'static_mask_bits', 'render_tex', 'tex_in',
  'fine_b', 'avgpool', 'tconv32', 'convex',
]
const prepare = async (engine: FhEngine, device: GPUDevice) => {
  if (!device.createComputePipelineAsync) return
  await Promise.allSettled(kernels.map(async name => {
    const source = engine.kernelSource(name)
    if (!source) return
    const module = device.createShaderModule({ code: source.code })
    await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: source.entry } })
  }))
}

// wasm-bindgen keeps a single module. Two concurrent initialisations would replace live Rust handles.
let wasm: ReturnType<typeof init> | undefined
const load = async (assets: FlyHighAssets, lifetime: AbortController) => {
  const { signal } = lifetime
  wasm ??= init({ module_or_path: assets.wasmUrl }).catch(error => { wasm = undefined; throw error })
  const [weights, manifest, graph] = await Promise.all([
    read(assets.weightsUrl, signal).then(r => r.arrayBuffer()),
    read(assets.manifestUrl, signal).then(r => r.text()),
    read(assets.graphUrl, signal).then(r => r.text()),
    wasm,
  ])
  signal.throwIfAborted()
  const engine = await FhEngine.create({})
  const device = engine.device() as GPUDevice
  try {
    signal.throwIfAborted()
    await prepare(engine, device)
    signal.throwIfAborted()
    const model = engine.loadModel(graph, manifest, new Uint8Array(weights))
    const lost = () => lifetime.abort()
    void device.lost.then(lost)
    device.addEventListener('uncapturederror', lost, { signal })
    return { engine, device, model }
  } catch (error) {
    device.destroy()
    engine.free()
    throw error
  }
}

type Shared = { lifetime: AbortController, ready: ReturnType<typeof load>, clients: number }
const engines = new Map<string, Shared>()

// Share the model across simultaneous players. The last detach drops the GPU allocations and
// cancels outstanding model requests. A later mount can recover after a failed load or lost device.
const acquire = (assets: FlyHighAssets, signal: AbortSignal, fail: () => void) => {
  const key = JSON.stringify([assets.wasmUrl, assets.weightsUrl, assets.manifestUrl, assets.graphUrl])
  let shared = engines.get(key)
  if (!shared) {
    const lifetime = new AbortController()
    const ready = load(assets, lifetime)
    shared = { lifetime, ready, clients: 0 }
    engines.set(key, shared)
    lifetime.signal.addEventListener('abort', () => {
      engines.delete(key)
      void ready.then(({ engine, model, device }) => {
        model.free()
        engine.free()
        device.destroy()
      }, () => {})
    })
  }
  const entry = shared
  entry.clients++
  entry.lifetime.signal.addEventListener('abort', fail, { signal })
  signal.addEventListener('abort', () => {
    if (--entry.clients === 0) entry.lifetime.abort()
  })
  return entry.ready
}

type Tick = { present: { frame: Picture, mid: boolean } | null, generate: Request[] }

/** A single, fixed-size video. push takes media milliseconds, tick takes display milliseconds. */
export type FlyHighStream = {
  push: (pts: number) => Promise<void>
  tick: (now: number, sourceInterval: number) => boolean
  reset: (rate: number) => void
  modeChange: () => void
}

/**
 * Own a warmed-up stream until abort. The low-latency pacer interpolates only the latest pair,
 * keeping the original audio clock. The picture stays native until the first generated frame.
 */
export const openStream = async (
  assets: FlyHighAssets, video: HTMLVideoElement, canvas: HTMLCanvasElement,
  signal: AbortSignal, fail: () => void,
): Promise<FlyHighStream> => {
  const { engine, device, model } = await acquire(assets, signal, fail)
  signal.throwIfAborted()
  // One full-resolution frame per texture. Bound the ring at 20 * 1080p RGBA, even for UHD video.
  const scale = Math.min(1, Math.sqrt((1920 * 1080) / (video.videoWidth * video.videoHeight)))
  const fit = (size: number) => Math.max(2, Math.floor(size * scale / 2) * 2)
  const width = fit(video.videoWidth), height = fit(video.videoHeight)
  const freeAt = Array.from({ length: 8 }, () => 0)
  const stream = engine.stream(model, { width, height, fastRender: true, linearT: true },
    { mode: 'realtime', inputs: 12, outputs: freeAt.length })
  try {
    await warmUp(device, stream)
    signal.throwIfAborted()
  } catch (error) {
    stream.free()
    throw error
  }
  let busy = false
  signal.addEventListener('abort', () => { if (!busy) stream.free() })
  const options = { ...pacerDefaults(), mode: 'auto', fpsLimit: 60, lowLatency: true, playbackRate: video.playbackRate }
  const pacer = new FhPacer(options)
  signal.addEventListener('abort', () => pacer.free())
  const nudge = new ReadbackNudge(device)
  const costs = new CostSampler({
    wantsPair: () => pacer.wantsPair(),
    costSample: (...args) => !signal.aborted && pacer.costSample(...args),
  }, nudge)
  const source = new VideoSource(device, stream)
  canvas.width = width
  canvas.height = height
  const presenter = new CanvasPresenter(device, canvas, stream)
  signal.addEventListener('abort', () => presenter.ctx.unconfigure())

  const history: number[] = []
  let generation = 0
  const ticks: number[] = []
  let displayTime = 0
  let lastSource: number | undefined
  let lastMid = -Infinity
  let lastPresent = -Infinity

  const reset = (rate: number) => {
    generation++
    stream.reset()
    const now = performance.now()
    pacer.reset(now)
    // v0.22.0 resets omitted options, including the 60 fps cap and low-latency mode.
    if (rate > 0 && rate !== options.playbackRate) {
      options.playbackRate = rate
      pacer.setOptions(now, options)
    }
    history.length = ticks.length = displayTime = 0
    freeAt.fill(0)
    lastSource = undefined
    lastMid = lastPresent = -Infinity
  }
  const generate = (now: number, requests: Request[]) => {
    for (const request of requests) {
      const slot = freeAt.findIndex(time => time <= now)
      const deadline = pacer.deadline(request.id)
      if (slot === -1 || deadline === undefined || deadline < now || !costs.generate(stream, request, slot)) {
        pacer.skipped(request.id)
        continue
      }
      // A dropped picture gets no presentation callback. Hold its slot beyond the maximum queue delay.
      freeAt[slot] = Math.max(request.due_ms, now) + 250
      pacer.generated(now, request.id, slot)
    }
  }
  const push = async (pts: number) => {
    const slot = busy ? -1 : stream.nextInput(history)
    if (slot < 0) return reset(video.playbackRate)
    busy = true
    const current = generation
    try {
      const now = performance.now()
      source.write(slot, video)
      const previous = history.at(-1)
      const change: { kind: string, motion?: number } = previous === undefined
        ? { kind: 'motion' }
        : await nudge.wrap(stream.classify(previous, slot))
      if (signal.aborted || current !== generation) return
      // Finish the old pair before replacing the stream's motion with the new one.
      generate(now, pacer.sourceFrame(now, { id: slot, ptsMs: pts, kind: change.kind, motion: change.motion }))
      const pushed = costs.push(stream, slot, pts)
      const ready = performance.now()
      generate(ready, pacer.pairReady(ready))
      if (pushed.statsPending) await nudge.wrap(stream.stats())
      if (signal.aborted || current !== generation) return
      lastSource = now
      history.push(slot)
      if (history.length > 8) history.shift()
    } catch (error) {
      if (!signal.aborted && current === generation) throw error
    } finally {
      busy = false
      if (signal.aborted) stream.free()
    }
  }
  const tick = (now: number, sourceInterval: number) => {
    const stale = Math.max(100, sourceInterval * 1.6)
    if (lastSource !== undefined && now - lastSource > stale) reset(video.playbackRate)
    // FlyHigh needs ten consistent display intervals. Variable refresh can alternate short
    // and long callbacks indefinitely. Average the observed rate over at most 24 callbacks,
    // never advance past the current one or trail it by more than one 60 Hz interval.
    const previous = ticks.at(-1)
    if (previous !== undefined && now - previous > 50) {
      pacer.hostStall(now, now - previous)
      ticks.length = 0
    }
    const step = ticks.length ? (now - ticks[0]!) / ticks.length : 0
    displayTime = ticks.length < 4 ? now : Math.max(now - Math.min(step, 1000 / 60), Math.min(now, displayTime + step))
    ticks.push(now)
    if (ticks.length > 24) ticks.shift()
    const { present, generate: requests } = pacer.tick(displayTime) as Tick
    if (present) {
      if (present.mid && 'output' in present.frame) lastMid = now
      if (now - lastMid < 250) {
        presenter.present(present.frame)
        lastPresent = now
      }
      if ('output' in present.frame) freeAt[present.frame.output] = 0
    }
    generate(now, requests)
    return now - lastMid < 250 && now - lastPresent < stale
  }
  return { push, tick, reset, modeChange: () => pacer.modeChange(performance.now()) }
}
