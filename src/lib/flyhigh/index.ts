import type { VideoLayer } from '../react/components/video-layer'
import type { FlyHighStream } from './stream'

/** URLs for the v0.22.0 WebAssembly module, flyhighfg.bin, flyhighfg.json and graph.json. */
export type FlyHighAssets = { wasmUrl: string, weightsUrl: string, manifestUrl: string, graphUrl: string }

/** Interpolating means the layer has actually presented generated frames recently. */
export type FlyHighStatus = 'loading' | 'original' | 'interpolating' | 'unavailable'

/**
 * Interpolate a native video towards 60 fps. Reads presented frames directly, leaving audio, the
 * source timeline and remuxer untouched. The caller owns the initially hidden, dedicated canvas.
 */
export const attachFlyHigh = ({
  video, canvas, onStatus, ...assets
}: Parameters<VideoLayer>[0] & FlyHighAssets & {
  onStatus?: (status: FlyHighStatus) => void
}): ReturnType<VideoLayer> => {
  const lifetime = new AbortController()
  const { signal } = lifetime
  let session: AbortController | undefined
  let stream: FlyHighStream | undefined
  let frame: number | undefined
  let tick: number | undefined
  let last: VideoFrameCallbackMetadata | undefined
  const intervals: number[] = []
  let interval = 0
  let status: FlyHighStatus | undefined

  const show = (next: FlyHighStatus) => {
    if (status === next) return
    status = next
    canvas.hidden = next !== 'interpolating'
    onStatus?.(next)
  }
  const release = () => {
    if (tick !== undefined) cancelAnimationFrame(tick)
    tick = undefined
    session?.abort()
    session = stream = undefined
    canvas.hidden = true
  }
  const destroy = () => {
    if (signal.aborted) return
    lifetime.abort()
    if (frame !== undefined) video.cancelVideoFrameCallback(frame)
    release()
  }
  const fail = () => {
    if (signal.aborted) return
    destroy()
    show('unavailable')
  }
  const away = () => video.ownerDocument.hidden || !!video.ownerDocument.pictureInPictureElement
  const playable = () => !signal.aborted && !video.paused && !video.seeking && !video.ended
    && video.playbackRate > 0 && video.videoWidth > 0 && video.videoHeight > 0 && !away()

  const draw = (now: number) => {
    tick = undefined
    if (!stream || frame === undefined) return
    try {
      if (!playable()) return stop()
      show(stream.tick(now, interval * 1000 / video.playbackRate) ? 'interpolating' : 'original')
      if (!signal.aborted) tick = requestAnimationFrame(draw)
    } catch { fail() }
  }
  const open = async () => {
    const controller = new AbortController()
    session = controller
    show('loading')
    try {
      const { openStream } = await import('./stream')
      if (controller.signal.aborted) return
      const ready = await openStream(assets, video, canvas, controller.signal, fail)
      if (!controller.signal.aborted) stream = ready
    } catch {
      if (!controller.signal.aborted) fail()
    }
  }
  const take: VideoFrameRequestCallback = (_, metadata) => {
    frame = undefined
    if (!playable()) return stop()
    frame = video.requestVideoFrameCallback(take)
    try {
      const previous = last
      last = metadata
      if (!previous) return
      const step = metadata.mediaTime - previous.mediaTime
      const frames = metadata.presentedFrames - previous.presentedFrames
      if (step <= 0 || frames !== 1 || (interval && step > interval * 1.6)) reset()
      // The lower quartile discounts missing frames. Avoid even loading WebGPU for 59.94/60 fps.
      if (step > 0 && step < 0.5 && frames > 0 && intervals.push(step / frames) === 8) {
        interval = intervals.sort((a, b) => a - b)[2]!
        intervals.length = 0
        if (video.playbackRate / interval >= 59) {
          release()
          show('original')
        } else if (!session) void open()
      }
      if (!interval || !stream) return
      const active = stream
      void active.push(metadata.mediaTime * 1000).catch(() => { if (stream === active) fail() })
      if (tick === undefined) tick = requestAnimationFrame(draw)
    } catch { fail() }
  }
  const reset = () => {
    show('original')
    stream?.reset(video.playbackRate)
  }
  const stop = () => {
    if (frame !== undefined) video.cancelVideoFrameCallback(frame)
    if (tick !== undefined) cancelAnimationFrame(tick)
    frame = tick = last = undefined
    interval = intervals.length = 0
    try { reset() } catch { fail() }
  }
  const resume = () => {
    if (playable() && frame === undefined) frame = video.requestVideoFrameCallback(take)
  }
  const restart = () => { stop(); resume() }
  const close = () => { release(); stop() }
  if (typeof navigator === 'undefined' || !navigator.gpu || !video.requestVideoFrameCallback) {
    fail()
  } else {
    for (const type of ['pause', 'waiting', 'seeking']) video.addEventListener(type, stop, { signal })
    for (const type of ['playing', 'seeked']) video.addEventListener(type, resume, { signal })
    for (const type of ['ended', 'emptied', 'error']) video.addEventListener(type, close, { signal })
    video.addEventListener('resize', () => { close(); resume() }, { signal })
    video.addEventListener('ratechange', restart, { signal })
    // The player may open a separate subtitle mirror in PiP. Its events do not bubble.
    video.ownerDocument.addEventListener('enterpictureinpicture', close, { capture: true, signal })
    video.ownerDocument.addEventListener('leavepictureinpicture', resume, { capture: true, signal })
    video.ownerDocument.addEventListener('visibilitychange', () => away() ? close() : resume(), { signal })
    video.ownerDocument.addEventListener('fullscreenchange', () => stream?.modeChange(), { signal })
    show('original')
    resume()
  }
  return { onOutput: output => { if (!signal.aborted && output.type === 'run') restart() }, destroy }
}
