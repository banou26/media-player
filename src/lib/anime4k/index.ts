import type { VideoLayer } from '../react/components/video-layer'
import type { Engine, Quality } from './engine'

/** Below this enlargement the original does not run either: there is nothing to win. */
const WORTHWHILE = 1.2
/** How much of a frame's time the card may take. Above it, the picture falls behind the sound. */
const AFFORDABLE = 0.6
/**
 * Milliseconds between two pictures. A browser tells the page about only four in five at 60 a second, so a faster film
 * would lose more in smoothness than it gains in sharpness (Chromium on a 60 Hz screen, 2026-12-22).
 */
const FASTEST = 21
/** How many pictures the speed of the film is judged by, and how many the card. */
const STEPS = 12, SAMPLE = 24
/** Milliseconds after which the card is judged by fewer: until then the film is a slide show on one that is much too slow. */
const PATIENCE = 2_000

let usable: Promise<boolean> | undefined
/**
 * Whether this browser has a graphics card to run it on and hands it the pictures of a video. Asked once per page, since
 * the answer can take half a second.
 */
export const canUpscale = () => usable ??= (async () => {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter || adapter.info.isFallbackAdapter) return false
  const device = await adapter.requestDevice()
  try {
    const texture = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: 2 | 16 /* COPY_DST, RENDER_ATTACHMENT */ })
    device.queue.copyExternalImageToTexture({ source: document.createElement('video') }, { texture }, [1, 1])
    return true
  } catch (cause) {
    // An empty video has nothing to give. Firefox 161 refuses any video, as something of the wrong type.
    return !(cause instanceof TypeError)
  } finally {
    device.destroy()
  }
})().catch(() => false)

/**
 * Anime4K over a local video: line art restored and doubled in size on the graphics card, drawn over the picture and
 * under the subtitles. Off by itself while the video is not shown larger than it is or runs at 48 pictures a second or
 * more, and for good in this video when the card cannot keep up. The video underneath keeps playing as it always does.
 */
export const attachAnime4K: VideoLayer = ({ video, canvas }) => {
  const page = video.ownerDocument
  const view = page.defaultView!
  const lifetime = new AbortController()
  const { signal } = lifetime
  let engine: Engine | undefined
  let opening = false
  let quality: Quality = 'full'
  let losses = 0
  let callback: number | undefined
  // one picture at a time on the card, and only the newest of those that wait for it
  let busy = false
  let waiting = false
  let last: VideoFrameCallbackMetadata | undefined
  let steps: number[] = []
  let took: number[] = []

  const close = () => {
    engine?.destroy()
    engine = undefined
    busy = waiting = false
    canvas.hidden = true
  }
  const destroy = () => {
    if (signal.aborted) return
    lifetime.abort()
    if (callback !== undefined) video.cancelVideoFrameCallback(callback)
    sizes.disconnect()
    close()
  }
  const fail = (cause: unknown) => {
    if (signal.aborted) return
    console.warn('[media-player] Anime4K stopped', cause)
    destroy()
  }

  // Milliseconds from one picture to the next. One the browser dropped makes a step longer, never shorter, so the film's
  // own is among the shortest of the last few. Not the very shortest, which can be an odd one.
  const interval = () => steps.length < STEPS ? Infinity : [...steps].sort((a, b) => a - b)[1]!
  const worthwhile = () => video.videoWidth > 0 && interval() >= FASTEST
    && Math.min(video.clientWidth / video.videoWidth, video.clientHeight / video.videoHeight) * view.devicePixelRatio > WORTHWHILE
  const open = async () => {
    opening = true
    close()
    try {
      const { createEngine } = await import('./engine')
      const made = await createEngine(canvas, video.videoWidth, video.videoHeight, quality, signal)
      if (signal.aborted) return made.destroy()
      engine = made
      void made.lost.then(() => {
        if (signal.aborted || engine !== made) return
        close()
        if (++losses > 1) fail(new Error('The graphics card was lost twice'))
        else present()
      })
    } catch (cause) {
      return fail(cause)
    } finally {
      opening = false
    }
    present()
  }
  const present = () => {
    if (signal.aborted || opening) return
    if (page.hidden || !worthwhile()) return close()
    // on its way somewhere: the last picture stays, as it does in the video itself
    if (video.readyState < 2) return
    if (engine?.width !== video.videoWidth || engine.height !== video.videoHeight) {
      // how fast it plays comes first: for a film that is left alone there is nothing to open
      return video.paused || steps.length === STEPS ? void open() : close()
    }
    if (busy) {
      waiting = true
      return
    }
    busy = true
    const used = engine
    const started = performance.now()
    // What a card does after it was lost or let go is of no interest: `engine` is another one by then.
    void used.draw(video).then(() => {
      if (engine !== used) return
      busy = false
      canvas.hidden = false
      pace(performance.now() - started)
      if (!waiting) return
      waiting = false
      present()
    }, (cause) => {
      if (engine !== used) return
      // a film that has just loaded may have no picture to take yet, and tells when it does
      if (last) return fail(cause)
      busy = waiting = false
    })
  }
  const pace = (time: number) => {
    if (video.paused) return
    took.push(time)
    // one picture alone can take long for any reason, a computer that slept included
    const enough = took.length >= 3 && took.reduce((sum, one) => sum + one) >= PATIENCE
    if (took.length < SAMPLE && !enough) return
    const typical = took.sort((a, b) => a - b)[took.length >> 1]!
    took = []
    if (typical < AFFORDABLE * interval()) return
    if (quality === 'light') return fail(new Error(`${Math.round(typical)} ms a picture is too slow`))
    quality = 'light'
    void open()
  }

  const follow: VideoFrameRequestCallback = (_, metadata) => {
    callback = video.requestVideoFrameCallback(follow)
    if (last && !video.paused) {
      // pictures the page was not told about still count
      const step = (metadata.mediaTime - last.mediaTime) * 1000 / video.playbackRate / (metadata.presentedFrames - last.presentedFrames)
      if (step > 1) steps = [...steps, step].slice(-STEPS)
    }
    last = metadata
    present()
  }
  const sizes = new ResizeObserver(present)
  sizes.observe(video)
  // No frame comes for a picture that stands still, so what changes under a paused video draws it once more.
  for (const type of ['loadeddata', 'seeked', 'resize', 'pause']) video.addEventListener(type, present, { signal })
  video.addEventListener('emptied', () => {
    close()
    last = undefined
    steps = []
  }, { signal })
  page.addEventListener('visibilitychange', present, { signal })
  callback = video.requestVideoFrameCallback(follow)
  present()
  return { onOutput: () => {}, destroy }
}
