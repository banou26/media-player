import type { DecodedVideoFrame, Remuxer, VideoInfo } from 'libav-wasm'

import { createYuvRenderer } from './yuv-renderer'
import { latePictures, softwareFrame, softwareSurfaces } from './video-surface'

// Five waiting pictures plus the picture retained for context restoration.
// A read reserves its slots until it settles, including across async seeks.
const CAPACITY = 5
/**
 * Where the sound of a paused film counts as, in ms: before every picture, so the decoder leaves none out. It still ends
 * its reads early, and a film that goes on does not wait for the picture it was paused at.
 */
const PAUSED_MS = -1e9

export const createSoftwareVideo = (
  video: HTMLVideoElement,
  subtitles: HTMLElement,
  info: VideoInfo,
  remuxer: Pick<Remuxer, 'readVideo'>,
  wakeAudio: () => void,
  /** Puts the decoder back to the playhead. */
  rewind: () => void,
  fail: (error: unknown) => void,
) => {
  const canvas = video.ownerDocument.createElement('canvas')
  canvas.dataset.softwareVideo = ''
  canvas.hidden = true
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none'
  const renderer = createYuvRenderer(canvas)
  video.after(canvas)
  softwareSurfaces.set(video, canvas)

  // Size both simple cues and the canvas-only JASSUB surface to the same
  // contained picture. Keep intrinsic dimensions available even before play.
  const previous = ['width', 'height', 'margin'].map(key => [key, subtitles.style.getPropertyValue(key)])
  const layout = () => {
    const scale = Math.min(video.clientWidth / canvas.width, video.clientHeight / canvas.height)
    if (!(scale > 0)) return
    subtitles.style.width = canvas.width * scale + 'px'
    subtitles.style.height = canvas.height * scale + 'px'
    subtitles.style.margin = 'auto'
  }
  const resize = ({ width, height, sarNum, sarDen }: VideoInfo | DecodedVideoFrame) => {
    const display = Math.max(1, Math.round(width * sarNum / sarDen))
    if (canvas.width === display && canvas.height === height) return
    canvas.width = display
    canvas.height = height
    layout()
    video.dispatchEvent(new Event('resize'))
  }
  resize(info)
  const observer = new ResizeObserver(layout)
  observer.observe(video)

  const queue: DecodedVideoFrame[] = []
  let epoch = 0
  let generation: number | undefined
  let busy = false
  let ended = false
  let first = true
  let needAudio = false
  let audioBlocked = false
  let raf = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let view: Window | null = null
  let destroyed = false
  let horizon = 0
  let end: number | undefined
  let drawnAt = 0
  // a decoder that is only slow still draws one now and then
  latePictures.set(video, () => !queue.length && !ended && performance.now() - drawnAt > 250)
  /** The picture the decoder last went on from, in ms. Those before it were left out. */
  let resumedMs = 0
  /** Where the playhead moves to once that part is prepared, in seconds. */
  let preparing: number | undefined

  const present = () => {
    const now = video.currentTime * 1000
    let due: DecodedVideoFrame | undefined
    // A seek lands on the first PTS at or after the target. Show that one
    // immediately even if paused between timestamps, then follow audio.
    while (queue.length && (first || queue[0].ptsMs <= now)) {
      due = queue.shift()
      if (first) break
    }
    if (!due) return
    first = false
    resize(due)
    renderer.draw(due)
    drawnAt = performance.now()
    if (canvas.hidden) {
      canvas.hidden = false
      video.dispatchEvent(new Event('resize'))
    }
    canvas.dataset.ptsMs = String(due.ptsMs)
    video.dispatchEvent(new Event(softwareFrame))
  }

  const fill = async () => {
    if (destroyed || busy || generation === undefined || ended || needAudio) return
    if (queue.length >= CAPACITY) return
    const token = epoch
    let cancelled = false
    busy = true
    try {
      const result = await remuxer.readVideo({
        maxFrames: CAPACITY - queue.length,
        // the sound does not wait for a slow decoder, but in a paused film it stands still and no picture is late
        fromMs: video.paused && !video.ended ? PAUSED_MS : (preparing ?? video.currentTime) * 1000,
      })
      if (epoch !== token || result.generation !== generation) return
      for (const frame of result.frames) {
        if (frame.generation !== generation) continue
        queue.push(frame)
        if (frame.afterGap) resumedMs = frame.ptsMs
        horizon = (frame.ptsMs + frame.durationMs) / 1000
      }
      ended = result.finished
      if (ended) end = horizon
      cancelled = result.cancelled
      needAudio = result.backpressure
      const retry = audioBlocked && (result.frames.length > 0 || ended)
      if (retry) audioBlocked = false
      if (first) present()
      if (needAudio || retry) wakeAudio()
    } catch (error) {
      if (epoch === token) { ended = true; fail(error) }
    } finally {
      if (epoch === token) {
        busy = false
        // A decoder that is behind cannot wait for the screen's next frame. The retry of a failed read does, or it would spin.
        if (!cancelled) tick()
      }
    }
  }

  const stopTicking = () => {
    view?.cancelAnimationFrame(raf)
    clearTimeout(timer)
    raf = 0
  }

  // The browser keeps the screen on for a video with a picture, and this one has only the sound.
  let lock: Promise<WakeLockSentinel | void> | undefined
  const keepScreenOn = () => {
    const page = video.ownerDocument
    const wanted = !destroyed && !video.paused && !page.hidden
    if (wanted === !!lock) return
    void lock?.then((held) => held?.release())
    const asked = wanted ? page.defaultView?.navigator.wakeLock?.request('screen').catch(() => {}) : undefined
    lock = asked
    // a lock ends with the window that it is from, and with a look at another tab, while the film can go on elsewhere
    void asked?.then((held) => held?.addEventListener('release', () => { if (lock === asked) lock = undefined }))
  }

  const tick = () => {
    if (destroyed || generation === undefined) return
    keepScreenOn()
    if (preparing === undefined && !video.seeking) {
      present()
      // the sound of a paused film does not get to the picture the decoder went on from
      if (video.paused && !video.ended && video.currentTime * 1000 < resumedMs) return rewind()
    }
    if (queue.length <= 2) void fill()
    // The stage can move to a Document PiP window while the opener is hidden.
    const next = video.ownerDocument.defaultView
    if (view !== next) stopTicking()
    view = next
    if (view && !raf && !video.paused && !video.ended && (!ended || queue.length)) {
      const again = () => { stopTicking(); tick() }
      raf = view.requestAnimationFrame(again)
      // A hidden page gets no animation frame, and its film can be on in a picture in picture window.
      if (view.document.pictureInPictureElement) timer = setTimeout(again, 1000 / 30)
    }
  }

  const listening = new AbortController()
  const { signal } = listening
  video.addEventListener('playing', tick, { signal })
  video.addEventListener('seeked', tick, { signal })
  video.addEventListener('pause', keepScreenOn, { signal })

  const invalidate = () => {
    ++epoch
    generation = undefined
    queue.length = 0
    busy = ended = needAudio = audioBlocked = false
    first = true
    horizon = 0
    resumedMs = 0
    end = undefined
    renderer.clear()
    stopTicking()
  }
  return {
    tick, layout, invalidate,
    get needsAudio() { return needAudio },
    get audioBlocked() { return audioBlocked },
    /** Where the last picture that was decoded ends. */
    get horizon() { return horizon },
    /** Whether no picture comes any more, for the film is over or its picture cannot be drawn. */
    get ended() { return ended },
    /** When the next picture is due, undefined while that is not known. */
    get next() { return queue.length ? queue[0].ptsMs / 1000 : ended ? Infinity : undefined },
    /** Where the film's last picture ends, once it was decoded. */
    get end() { return end },
    move() { preparing = undefined },
    start(id: number, blocked = false, prepared?: number) {
      preparing = prepared
      generation = id
      audioBlocked = blocked
      tick()
    },
    audioRead(blocked: boolean) {
      audioBlocked = blocked
      needAudio = false
      if (blocked || queue.length <= 2) void fill()
    },
    destroy() {
      destroyed = true
      invalidate()
      observer.disconnect()
      listening.abort()
      keepScreenOn()
      renderer.destroy()
      canvas.remove()
      if (softwareSurfaces.get(video) !== canvas) return
      softwareSurfaces.delete(video)
      latePictures.delete(video)
      for (const [key, value] of previous) subtitles.style.setProperty(key, value)
    },
  }
}
