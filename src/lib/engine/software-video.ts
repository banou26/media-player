import type { DecodedVideoFrame, Remuxer, VideoInfo } from 'libav-wasm'

import { createYuvRenderer } from './yuv-renderer'
import { latePictures, softwareFrame, softwareSurfaces } from './video-surface'

// Five waiting pictures plus the picture retained for context restoration.
// A read reserves its slots until it settles, including across async seeks.
const CAPACITY = 5
// so many pictures in a row that cannot be decoded are more than a damaged spot
const DAMAGED_PICTURES = 500
/** Whether that is all that is wrong with a picture, so that the next one may be decoded. */
export const isDamagedPicture = (error: unknown) => String(error).includes('Invalid data')

export const createSoftwareVideo = (
  video: HTMLVideoElement,
  subtitles: HTMLElement,
  info: VideoInfo,
  remuxer: Pick<Remuxer, 'readVideo'>,
  wakeAudio: () => void,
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
  const resize = ({ width, height }: { width: number, height: number }) => {
    const sar = info.sarNum > 0 && info.sarDen > 0 ? info.sarNum / info.sarDen : 1
    const display = Math.max(1, Math.round(width * sar))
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
  // how many pictures in a row could not be decoded
  let damaged = 0
  let raf = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let view: Window | null = null
  let destroyed = false
  let horizon = 0
  let end: number | undefined
  let drawnAt = 0
  // a decoder that is only slow still draws one now and then
  latePictures.set(video, () => !queue.length && !ended && performance.now() - drawnAt > 250)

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
    busy = true
    try {
      const result = await remuxer.readVideo({ maxFrames: CAPACITY - queue.length })
      if (epoch !== token || result.generation !== generation) return
      damaged = 0
      for (const frame of result.frames) {
        if (frame.generation !== generation) continue
        queue.push(frame)
        horizon = (frame.ptsMs + frame.durationMs) / 1000
      }
      ended = result.finished
      if (ended) end = horizon
      needAudio = result.backpressure
      const retry = audioBlocked && (result.frames.length > 0 || ended)
      if (retry) audioBlocked = false
      if (first) present()
      if (needAudio || retry) wakeAudio()
    } catch (error) {
      if (epoch !== token) return
      // the next read goes on behind it
      if (isDamagedPicture(error) && ++damaged < DAMAGED_PICTURES) return
      ended = true
      fail(error)
    } finally {
      if (epoch === token) busy = false
      if (damaged) void fill()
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

  let preparing = false
  const tick = () => {
    if (destroyed || generation === undefined) return
    keepScreenOn()
    if (!preparing && !video.seeking) present()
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
    damaged = 0
    first = true
    horizon = 0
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
    move() { preparing = false },
    start(id: number, blocked = false, prepared = false) {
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
