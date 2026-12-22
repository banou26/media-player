import type { VideoLayer } from '../react/components/video-layer'
import type { Engine, Quality } from './engine'

/** Below this enlargement the original does not run either: there is nothing to win. */
const WORTHWHILE = 1.2
/** How much of a frame's time the card may take. Above it, the picture falls behind the sound. */
const AFFORDABLE = 0.6
const SAMPLE = 48

let usable: Promise<boolean> | undefined
/** Whether this browser has a graphics card to run it on. Asked once per page, since the answer can take half a second. */
export const canUpscale = () => usable ??= (async () => {
  const adapter = await navigator.gpu?.requestAdapter()
  return !!adapter && !adapter.info.isFallbackAdapter
})().catch(() => false)

/**
 * Anime4K over a local video: line art restored and doubled in size on the graphics card, drawn over the picture and
 * under the subtitles. Off by itself while the video is not shown larger than it is, and for good in this video when
 * the card cannot keep up. The video underneath keeps playing as it always does.
 */
export const attachAnime4K: VideoLayer = ({ video, canvas }) => {
  const page = video.ownerDocument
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
  let interval = Infinity
  let last = 0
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

  const worthwhile = () => !page.hidden && video.videoWidth > 0
    && Math.min(video.clientWidth / video.videoWidth, video.clientHeight / video.videoHeight)
      * (page.defaultView?.devicePixelRatio ?? 1) > WORTHWHILE
  const open = async () => {
    if (opening) return
    opening = true
    close()
    try {
      const { createEngine } = await import('./engine')
      const made = await createEngine(canvas, video.videoWidth, video.videoHeight, quality)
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
    if (!worthwhile()) {
      canvas.hidden = true
      return
    }
    // on its way somewhere: the last picture stays, as it does in the video itself
    if (video.readyState < 2) return
    if (engine?.width !== video.videoWidth || engine.height !== video.videoHeight) return void open()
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
      canvas.hidden = !worthwhile()
      pace(performance.now() - started)
      if (!waiting) return
      waiting = false
      present()
    }, (cause) => { if (engine === used) fail(cause) })
  }
  const pace = (time: number) => {
    if (signal.aborted || video.paused || took.push(time) < SAMPLE) return
    const typical = took.sort((a, b) => a - b)[SAMPLE / 2]!
    took = []
    if (typical < AFFORDABLE * interval) return
    if (quality === 'light') return fail(new Error(`${Math.round(typical)} ms a picture is too slow`))
    quality = 'light'
    void open()
  }

  const follow: VideoFrameRequestCallback = (_, { mediaTime }) => {
    callback = video.requestVideoFrameCallback(follow)
    const step = (mediaTime - last) * 1000 / video.playbackRate
    last = mediaTime
    if (step > 1) interval = Math.min(interval, step)
    present()
  }
  const sizes = new ResizeObserver(present)
  sizes.observe(video)
  // No frame comes for a picture that stands still, so what changes under a paused video draws it once more.
  for (const type of ['loadeddata', 'seeked', 'resize']) video.addEventListener(type, present, { signal })
  video.addEventListener('emptied', () => {
    canvas.hidden = true
    interval = Infinity
  }, { signal })
  page.addEventListener('visibilitychange', present, { signal })
  callback = video.requestVideoFrameCallback(follow)
  present()
  return { onOutput: () => {}, destroy }
}
