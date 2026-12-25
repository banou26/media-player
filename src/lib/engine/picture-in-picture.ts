import { drawPicture, pictureChange, pictures, scaleIn, shownSize } from './picture'
import { softwareFrame, softwareSurfaces, videoSize } from './video-surface'
import { isAppleWebKit } from '../utils/apple'
/**
 * Picture in picture with the subtitles burned in.
 *
 * The window takes a video element and nothing else, so subtitles painted on a canvas over the video
 * cannot come along. Each frame is composited with the subtitle canvas onto an offscreen canvas, whose
 * stream backs a hidden mirror element, which is the one that enters the window. The original element
 * keeps playing and stays the only audio source.
 */

const DEFAULT_MAX_WIDTH = 1280
/**
 * Burn-in becomes the picture the viewer actually watches, so it gets a higher ceiling than the
 * thumbnail-sized window does. A 4K source is still halved; see the note on `compositeWidth`.
 */
const BURN_IN_MAX_WIDTH = 1920
/**
 * Frame callbacks follow the BROWSER window's rendering, not the picture in picture window's: none with that window
 * minimized or off screen (one a second on niri), while the picture in picture window is still shown. A timer paints
 * once they have been silent this long. A picture that it has painted already is painted again only every
 * `SAME_REPAINT_MS`, for a subtitle change. `scripts/measure-picture-in-picture.mjs`, 2026-11-09, Chrome 156 on weston,
 * a 24 fps video, minimized or off screen: 0 different frames a second in the window before, 24 with this and `hidePicture`.
 */
const STALLED_MS = 100
const REPAINT_TICK_MS = 1000 / 60
const SAME_REPAINT_MS = 250
/** How far apart in the film the timer's pictures are on a phone: 30 a second, which a file may round to 32 ms. */
const PHONE_STEP_US = 32_000
/**
 * The subtitle surface is rendered on the same frame callbacks, from a worker whose frames reach the page only while
 * the page renders, so with the browser window off screen it keeps its last line. Drawn only while it is at most this
 * far behind the video's time, which a page rendering once a second still is.
 */
const STALE_SUBTITLES_S = 2
/** How long our own play or pause of the mirror takes to be heard of as its event. */
const FLUSH_FRAME_MS = 100
/** The longest a paused mirror plays to present the one frame that has changed. */
const FLUSH_LIMIT_MS = 1_000

type Box = { x: number, y: number, width: number, height: number }

/** The text as the page breaks it into lines, at a line break or where it wraps. A canvas breaks none. */
const shownLines = (text: Text) => {
  const range = text.ownerDocument.createRange()
  const starts = [0]
  let top = Infinity
  for (let at = 0; at < text.length; at++) {
    range.setStart(text, at)
    range.setEnd(text, at + 1)
    const rect = range.getClientRects()[0]
    if (!rect) continue
    if (rect.top - top > rect.height / 2) starts.push(at)
    top = rect.top
  }
  return starts.map((start, index) => text.data.slice(start, starts[index + 1]).trim())
}

/**
 * Draws simple-mode DOM cue lines onto the composite PiP canvas at their scaled position, their layer filling `box`. On a phone
 * held upright the layer is far higher than the film. The lines keep their shape then, and are as low in the film as in the layer.
 */
const drawSimpleCueBox = (
  context: CanvasRenderingContext2D,
  box: Box,
  layerRect: DOMRect,
  cueBox: HTMLElement,
) => {
  const scaleX = box.width / layerRect.width
  const scaleY = Math.max(scaleX, box.height / layerRect.height)
  const whole = cueBox.getBoundingClientRect()
  const top = box.y + (box.height - whole.height * scaleY) * (whole.top - layerRect.top) / (layerRect.height - whole.height)
  for (const cue of cueBox.querySelectorAll<HTMLElement>('.subtitle-cue-line')) {
    if (!cue.textContent?.trim()) continue
    const rect = cue.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    const style = getComputedStyle(cue)
    // the smaller scale: a line fits its box in a film of any shape
    const fontSize = Math.max(10, parseFloat(style.fontSize || '16') * scaleX)
    const x = box.x + (rect.left - layerRect.left) * scaleX
    const y = top + (rect.top - whole.top) * scaleY
    const width = rect.width * scaleX
    const height = rect.height * scaleY
    context.save()
    context.fillStyle = style.backgroundColor || 'rgba(0, 0, 0, 0.75)'
    context.fillRect(x, y, width, height)
    context.font = `${fontSize}px ${style.fontFamily || 'sans-serif'}`
    context.fillStyle = style.color || '#ffffff'
    context.direction = style.direction as CanvasDirection
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.shadowColor = 'rgba(0, 0, 0, 0.9)'
    context.shadowBlur = Math.max(1, 2 * scaleY)
    const lines = shownLines(cue.firstChild as Text)
    lines.forEach((line, index) => {
      context.fillText(line, x + width / 2, y + height * (index + 0.5) / lines.length, Math.max(1, width - 8 * scaleX))
    })
    context.restore()
  }
}

/**
 * `window` opens a real picture in picture window. `burn-in` cannot, and instead paints the
 * composite into the player itself so the browser's OWN picture in picture control carries the
 * subtitles with it.
 */
export type PictureInPictureMode = 'window' | 'burn-in'

export type PictureInPictureOptions = {
  video: HTMLVideoElement
  /**
   * The subtitle LAYER, not the canvas inside it.
   *
   * From jassub 2 the canvas is created and removed by the subtitle renderer, one per pipeline
   * build, so an element captured here would stop being the one being painted the moment the audio
   * track changed. The layer is what React owns for the life of the player, so hiding and restoring
   * it stays correct across a rebuild, and the canvas is looked up per frame.
   */
  subtitles: HTMLElement
  maxWidth?: number
  /**
   * Where the mirror is mounted. It must be in the document. Defaults to the video's parent in burn-in, where the
   * mirror is the picture, and to the body in a window, so the window can outlive the player (see `destroy`).
   */
  container?: HTMLElement
  /** Overrides detection. Passing a mode the browser cannot honour is the caller's problem. */
  mode?: PictureInPictureMode
  /** Burn-in only, so the chrome can light the control up and say what happened. */
  onBurnedInChange?: (burnedIn: boolean) => void
}

export type PictureInPictureController = {
  toggle: () => Promise<void>
  /**
   * Burn-in, or a window that is not open, ends here. An open window stays open for a second, and the
   * next controller created in the document in that time draws its own video into it, at that video's
   * shape: an app that replaces the player for the next episode keeps the window with no click, which
   * a new window would need. If no controller takes it in that second, it closes.
   */
  destroy: () => void
  mode: PictureInPictureMode
}

type Session = {
  composite: HTMLCanvasElement
  context: CanvasRenderingContext2D
  stream: MediaStream
  /** Has the stream take what is on the composite. */
  push: () => void
  mirror: HTMLVideoElement
}

const onPhone = () => matchMedia('(pointer: coarse)').matches

/** Chromium's own, so the types of the DOM do not have it. */
declare class MediaStreamTrackGenerator extends MediaStreamTrack {
  constructor(options: { kind: 'video' })
  readonly writable: WritableStream<VideoFrame>
}

/**
 * Chrome on Android takes 14 to 28 frames a second from the `captureStream()` of a page behind another app, and keeps the
 * others in memory, 0.5 MB each, until the page falls over. A track that is written to says when its last frame was
 * taken, so none waits behind it (Chrome 149, 2026-12-23). A computer keeps `captureStream()`, for a 60 fps video: it
 * showed 56 frames a second and such a track 35 (Chrome 151 on macOS, 2026-12-23).
 */
const streamOf = (composite: HTMLCanvasElement) => {
  if (!onPhone() || !('MediaStreamTrackGenerator' in globalThis)) return { stream: composite.captureStream(), push: () => {} }
  const track = new MediaStreamTrackGenerator({ kind: 'video' })
  const writer = track.writable.getWriter()
  const push = () => {
    if (!writer.desiredSize) return
    const frame = new VideoFrame(composite, { timestamp: performance.now() * 1000 })
    writer.write(frame).catch(() => frame.close())
  }
  return { stream: new MediaStream([track]), push }
}

/** How long a destroyed controller's window waits for the next one; a remounted player asks within a few frames. */
export const HAND_OVER_MS = 1000

let handedOver: { session: Session, close: () => void, cancel: () => void } | undefined

const handOver = (session: Session) => {
  handedOver?.close()
  const cancel = () => {
    clearTimeout(timer)
    session.mirror.removeEventListener('leavepictureinpicture', close)
    handedOver = undefined
  }
  const close = () => {
    cancel()
    if (document.pictureInPictureElement === session.mirror) void document.exitPictureInPicture().catch(() => {})
    for (const track of session.stream.getTracks()) track.stop()
    session.mirror.remove()
  }
  const timer = setTimeout(close, HAND_OVER_MS)
  session.mirror.addEventListener('leavepictureinpicture', close)
  handedOver = { session, close, cancel }
}

/** The window a destroyed controller left, until it closes. */
const takeOver = () => {
  const held = handedOver
  held?.cancel()
  return held?.session
}

const canComposite = () =>
  typeof HTMLCanvasElement !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype

/**
 * `pictureInPictureEnabled` alone is not enough: a permissions policy can withhold it on a browser
 * that implements the API perfectly well, and the prototype method is not suppressible. Requiring
 * both keeps a restricted frame out of `burn-in`, which is for browsers that CANNOT open a window
 * rather than for ones that are merely not allowed to.
 */
const canOpenWindow = () =>
  typeof document !== 'undefined' &&
  typeof HTMLVideoElement !== 'undefined' &&
  typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function' &&
  !!document.pictureInPictureEnabled

/**
 * Gecko, by a capability no other engine has and no policy can take away. A UA string would be
 * wrong twice over: it lies, and this has to stop applying the day Firefox ships the real API.
 */
export const isGecko = () =>
  typeof HTMLVideoElement !== 'undefined' && 'mozCaptureStream' in HTMLVideoElement.prototype

/** null means offer no control at all. A dead button is worse than no button. */
export const pictureInPictureMode = (): PictureInPictureMode | null => {
  if (!canComposite()) return null
  if (canOpenWindow()) return 'window'
  if (isGecko()) return 'burn-in'
  return null
}

/** Takes over the document's Media Session play/pause handlers and playback state while a session is open. */
export const createPictureInPicture = (options: PictureInPictureOptions): PictureInPictureController => {
  const { video, subtitles } = options
  const mode = options.mode ?? pictureInPictureMode() ?? 'window'
  const maxWidth = options.maxWidth ?? (mode === 'burn-in' ? BURN_IN_MAX_WIDTH : DEFAULT_MAX_WIDTH)

  let session: Session | undefined
  let handle: number | undefined
  let repaint: ReturnType<typeof setInterval> | undefined
  let lastFrame = 0
  let lastPaint = 0
  /** The `pictureTime` of the timer's last paint. */
  let painted = NaN
  /** The video's time at the last frame callback, which the subtitle surface was rendered for. */
  let frameTime = 0
  let syncing = false
  let releaseSync: (() => void) | undefined
  /** Burn-in only: a deliberate play/pause pair to push one frame, which must not reach the video. */
  let flushing = false
  /** Another frame came meanwhile, and the mirror may have stopped before it. */
  let flushAgain = false
  // Nothing can tell a session is being built until `enter` resolves, so without this a second click
  // starts a second pipeline whose timer and mirror are then unreachable. It covers EVERY branch of
  // `toggle`, not only the one that builds a session.
  let busy = false
  let destroyed = false
  let restore: (() => void) | undefined

  // In burn-in there is no window to be in: the session itself IS the mode being on.
  const active = () =>
    mode === 'burn-in'
      ? !!session
      : !!session && document.pictureInPictureElement === session.mirror

  const draw = (composite: HTMLCanvasElement, context: CanvasRenderingContext2D) => {
    context.filter = video.dataset.hdrFilter ?? 'none'
    drawPicture(context, video)
    context.filter = 'none'
    // Resolved per frame: the renderer replaces this element on every pipeline rebuild. A new
    // canvas keeps HTML's 300 by 150 default while jassub's worker boots, and copying it in Firefox
    // then blocks the page for 10 s on OffscreenCanvasDisplayHelper::GetSurfaceSnapshot, so the
    // renderer marks it `data-pending` until `ready` resolves.
    const surface = subtitles.querySelector('canvas')
    if (
      surface &&
      surface.style.display !== 'none' &&
      !('pending' in surface.dataset) &&
      surface.width > 0 &&
      surface.height > 0 &&
      Math.abs(video.currentTime - frameTime) <= STALE_SUBTITLES_S
    ) {
      const { x, y, width, height } = subtitleBox(composite, surface)
      context.drawImage(surface, x, y, width, height)
      return
    }
    const cueBox = subtitles.querySelector('.subtitle-cues-box') as HTMLElement | null
    if (!cueBox) return
    const layer = subtitles.getBoundingClientRect()
    if (layer.width > 0 && layer.height > 0) drawSimpleCueBox(context, subtitleBox(composite, layer), layer, cueBox)
  }

  /**
   * Where subtitles laid out at a size go. They have the shape of the file's picture, so they are not stretched over one
   * that is shown another way: burned in they are in the middle, as the page has them, and in a window at the bottom.
   */
  const subtitleBox = (composite: HTMLCanvasElement, { width, height }: { width: number, height: number }): Box => {
    if (!pictures.has(video)) return { x: 0, y: 0, width: composite.width, height: composite.height }
    const scale = scaleIn(composite, { width, height })
    const [left, over] = [composite.width - width * scale, composite.height - height * scale]
    return { x: left / 2, y: mode === 'burn-in' ? over / 2 : over, width: width * scale, height: height * scale }
  }

  // Sized off the intrinsic dimensions, never the layout, so only a video of another size, or HDR losing its filter, resizes
  // a canvas that a MediaStream is capturing. A window taken over starts at the size of the video before.
  const compositeSize = () => {
    // the CPU draws the filter HDR needs in Firefox (`hdr-video.ts`): at 1920 wide, 14 of a film's 24 frames a second
    const limit = video.dataset.hdrFilter ? Math.min(maxWidth, DEFAULT_MAX_WIDTH) : maxWidth
    let size = shownSize(video)
    const picture = pictures.get(video)
    // Burned in, the composite is what the page shows, and subtitles as wide as a picture on its side would be too
    // small to read. So it has the player's shape then, with the pixels of the page or, if more, those of the file.
    if (mode === 'burn-in' && picture) {
      const box = { width: video.clientWidth, height: video.clientHeight }
      const most = limit / Math.max(box.width, box.height)
      const scale = Math.max(devicePixelRatio, Math.min(most, 1 / scaleIn(box, size, picture.fill)))
      size = { width: Math.round(box.width * scale), height: Math.round(box.height * scale) }
    }
    const width = Math.min(size.width || limit, limit)
    return { width, height: Math.round(width * ((size.height || 9) / (size.width || 16))) }
  }

  const paint = () => {
    if (!session) return
    const { composite, context } = session
    const { width, height } = compositeSize()
    if (videoSize(video).width && (composite.width !== width || composite.height !== height)) {
      Object.assign(composite, { width, height })
    }
    lastPaint = performance.now()
    draw(composite, context)
    session.push()
  }

  /** When the picture that is on is due in the film, in microseconds. NaN where the browser does not tell: Firefox says 0. */
  const pictureTime = () => {
    try {
      const frame = new VideoFrame(video)
      const { timestamp } = frame
      frame.close()
      return timestamp || NaN
    } catch {
      return NaN
    }
  }

  const useFrameCallback = 'requestVideoFrameCallback' in video

  const loop = () => {
    lastFrame = performance.now()
    frameTime = video.currentTime
    paint()
    schedule()
  }

  const schedule = () => {
    if (destroyed || !session) return
    handle = useFrameCallback ? video.requestVideoFrameCallback(loop) : requestAnimationFrame(loop)
  }

  const stopLoop = () => {
    if (handle !== undefined) {
      if (useFrameCallback) video.cancelVideoFrameCallback(handle)
      else cancelAnimationFrame(handle)
    }
    if (repaint !== undefined) clearInterval(repaint)
    handle = undefined
    repaint = undefined
  }

  const publishState = () => {
    if (!('mediaSession' in navigator)) return
    navigator.mediaSession.playbackState = video.paused ? 'paused' : 'playing'
  }

  const onMirrorPlay = () => {
    if (syncing || flushing || !video.paused) return
    void video.play().catch(() => {})
  }

  /** Keeps `syncing` set past a mirror's queued `play` event so our own `mirror.play()` cannot resume `video`. */
  const suppressNextMirrorPlay = (mirror: HTMLVideoElement) => {
    releaseSync?.()
    syncing = true
    const release = () => {
      if (releaseSync !== release) return
      clearTimeout(timer)
      mirror.removeEventListener('play', release)
      releaseSync = undefined
      syncing = false
    }
    releaseSync = release
    const timer = setTimeout(release, FLUSH_FRAME_MS)
    mirror.addEventListener('play', release, { once: true })
    return release
  }

  const playMirrorSilently = (mirror: HTMLVideoElement) => {
    const release = suppressNextMirrorPlay(mirror)
    void mirror.play().catch((error: unknown) => {
      if ((error as DOMException)?.name !== 'AbortError') release()
    })
  }

  /**
   * Reached on a browser whose window controls drive the popped out element directly instead of going
   * through the Media Session. Firefox is that browser, and in burn-in its window is driving the
   * element the viewer is watching, so its pause IS the intent and has to stick.
   *
   * Both arms are idempotent by comparing against the video rather than by holding a flag: if the
   * video is already paused this event is the echo of our own `mirror.pause()` and means nothing.
   */
  let bootPause: HTMLVideoElement | undefined
  const onMirrorPause = () => {
    // Entry queued a pause before the viewer resumed the master clock.
    if (bootPause && bootPause === session?.mirror) { bootPause = undefined; return }
    if (syncing || flushing) return
    if (!video.paused) video.pause()
    // In window mode the mirror must never be left paused; see `onVideoPause`.
    if (mode === 'burn-in') return
    if (session) playMirrorSilently(session.mirror)
  }

  const onVideoPlay = () => {
    publishState()
    if (session) playMirrorSilently(session.mirror)
  }

  /**
   * In WINDOW mode, never pause the mirror. A paused element stops rendering its MediaStream, so the
   * window freezes on its last frame: measured at 0 of 57,600 pixels moving on a seek. Transport
   * state travels through the Media Session instead, which is what the window reads for its button.
   *
   * In BURN-IN the mirror must follow the video exactly, or the browser's own window shows "playing"
   * over a picture that is not moving and its pause button can never resume. A frozen mirror is
   * correct there because the picture is not moving either; `onVideoSeeked` covers the one case where
   * the frame has to change while paused.
   */
  const onVideoPause = () => {
    publishState()
    if (mode === 'burn-in') session?.mirror.pause()
  }

  /** A paused mirror renders nothing, so a scrub would leave the old frame on screen forever. */
  const onVideoSeeked = () => {
    // Subtitles repaint on `seeked` without waiting for a frame callback, so a seek while paused
    // stays fresh even when no requestVideoFrameCallback fires after it.
    frameTime = video.currentTime
    if (mode !== 'burn-in' || !session || !video.paused) return
    flushAgain = flushing
    if (flushing) return
    flushing = true
    const { mirror } = session
    paint()
    void mirror.play()
      .then(() => new Promise<void>((resolve) => {
        setTimeout(resolve, FLUSH_LIMIT_MS)
        mirror.requestVideoFrameCallback?.(() => resolve())
        // what was painted before it played may have been dropped
        paint()
      }))
      .catch(() => {})
      .finally(() => {
        // unless the viewer pressed play meanwhile
        if (video.paused) mirror.pause()
        // the pause event is queued, so the guard has to outlive this tick
        setTimeout(() => {
          flushing = false
          if (flushAgain) onVideoSeeked()
        }, FLUSH_FRAME_MS)
      })
  }

  const mediaSessionActions: [MediaSessionAction, MediaSessionActionHandler][] = [
    ['play', () => { void video.play().catch(() => {}) }],
    ['pause', () => video.pause()],
  ]

  const bindMediaSession = (bind: boolean) => {
    if (!('mediaSession' in navigator)) return
    for (const [action, handler] of mediaSessionActions) {
      try {
        navigator.mediaSession.setActionHandler(action, bind ? handler : null)
      } catch {
        // an action the browser does not know is not worth surfacing
      }
    }
    // left as it was, it would win over what the browser sees of the page from here on
    if (!bind) navigator.mediaSession.playbackState = 'none'
  }

  const start = () => {
    frameTime = video.currentTime
    schedule()
    const step = onPhone() ? PHONE_STEP_US : 1
    repaint = setInterval(() => {
      const now = performance.now()
      if (now - lastFrame < STALLED_MS) return
      const picture = pictureTime()
      // a software decoder tells of each picture itself, so none of them is new here
      const same = video.paused || softwareSurfaces.has(video) || Math.abs(picture - painted) < step * video.playbackRate
      if (same && now - lastPaint < SAME_REPAINT_MS) return
      painted = picture
      paint()
    }, REPAINT_TICK_MS)
  }

  /** A frame that no frame callback tells of: a software decoder's, or the same one shown another way. */
  const onOtherFrame = () => {
    lastFrame = performance.now()
    frameTime = video.currentTime
    paint()
    if (video.paused) onVideoSeeked()
  }

  const listen = (mirror: HTMLVideoElement) => {
    mirror.addEventListener('play', onMirrorPlay)
    mirror.addEventListener('pause', onMirrorPause)
    mirror.addEventListener('leavepictureinpicture', onLeave)
    video.addEventListener('play', onVideoPlay)
    video.addEventListener('pause', onVideoPause)
    video.addEventListener('seeked', onVideoSeeked)
    video.addEventListener(softwareFrame, onOtherFrame)
    video.addEventListener(pictureChange, onOtherFrame)
    bindMediaSession(true)
    publishState()
  }

  /** Lets go of the session, mirror and window left as they are. */
  const detach = () => {
    releaseSync?.()
    stopLoop()
    if (session) bindMediaSession(false)
    video.removeEventListener('play', onVideoPlay)
    video.removeEventListener('pause', onVideoPause)
    video.removeEventListener('seeked', onVideoSeeked)
    video.removeEventListener(softwareFrame, onOtherFrame)
    video.removeEventListener(pictureChange, onOtherFrame)
    const held = session
    session = undefined
    held?.mirror.removeEventListener('play', onMirrorPlay)
    held?.mirror.removeEventListener('pause', onMirrorPause)
    held?.mirror.removeEventListener('leavepictureinpicture', onLeave)
    return held
  }

  const teardown = () => {
    const held = detach()
    if (held) {
      for (const track of held.stream.getTracks()) track.stop()
      held.mirror.remove()
    }
    // AFTER the mirror is gone. Restoring first puts the real picture and the overlay back while the
    // composite is still mounted and painting, which is the doubled subtitles this mode exists to avoid.
    // A burn-in that never built a session can still have swapped the picture.
    restore?.()
  }

  const onLeave = () => teardown()

  /**
   * Window only, while it is open. A video shown in the page moves its picture on the page's rendering only, so with the
   * browser window minimized or off screen every read got the same frame for 250 ms: 4 different frames a second
   * however fast the timer painted. A hidden one gives a fresh frame on each read. Chrome's own picture in picture
   * leaves only a placeholder in the page too.
   */
  const hidePicture = () => {
    const visibility = video.style.visibility
    video.style.visibility = 'hidden'
    restore = () => {
      restore = undefined
      video.style.visibility = visibility
    }
  }

  /**
   * Swap the composite in as the player's picture.
   *
   * The real element is dimmed, never `display: none`: jassub sizes the subtitle canvas from its
   * `offsetWidth`/`offsetHeight`, and a collapsed box silently yields a composite with no subtitles
   * in it, which is exactly the thing being asked for.
   *
   * The LAYER is what gets hidden, rather than the canvas inside it. The canvas is replaced whenever
   * the pipeline is rebuilt, so hiding that would leave the replacement visible over the composite
   * (doubled subtitles) and would restore `visibility` onto an element that is no longer in the tree
   * (subtitles gone for the rest of the session). The layer outlives both. It keeps its box too:
   * simple-mode lines, and a canvas-only JASSUB, are measured in it.
   */
  const present = (mirror: HTMLVideoElement) => {
    const { opacity } = video.style
    const { visibility } = subtitles.style
    mirror.style.cssText =
      'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;z-index:1'
    video.style.opacity = '0'
    subtitles.style.visibility = 'hidden'
    restore = () => {
      restore = undefined
      video.style.opacity = opacity
      subtitles.style.visibility = visibility
    }
  }

  const enter = async () => {
    const composite = Object.assign(document.createElement('canvas'), compositeSize())
    // The alpha channel is unused but has to stay: with `{ alpha: false }` Chrome's captureStream
    // delivers the first frame and then nothing, with the track still "live" and no error anywhere.
    const context = composite.getContext('2d')
    if (!context) throw new Error('the picture in picture composite has no 2d context')

    const mirror = document.createElement('video')
    mirror.muted = true
    mirror.playsInline = true
    // Burn-in gets its real size from `present`. Firefox will not offer its own control below 140px
    // in either dimension, so the 1px parking spot the window arm uses can never qualify.
    if (mode === 'burn-in') present(mirror)
    // inside the view, or Safari's window stays empty (iPadOS 26.5)
    else mirror.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:0;top:0'

    // one frame before the capture starts, so the stream has content from its first moment
    draw(composite, context)

    const mine: Session = { composite, context, ...streamOf(composite), mirror }
    session = mine
    mine.push()
    mirror.srcObject = mine.stream
    ;(options.container ?? (mode === 'burn-in' ? video.parentElement : null) ?? document.body).appendChild(mirror)

    start()
    let bootPlaying = true
    const onBootPlay = () => { bootPlaying = false }
    mirror.addEventListener('play', onBootPlay, { once: true })
    void mirror.play().catch(onBootPlay)

    // requestPictureInPicture rejects while readyState is 0. Safari takes a timer that the press has set for the press
    // itself, for a second, and `loadedmetadata` not (iPadOS 26.5, 2026-12-23).
    await new Promise<void>((resolve) => {
      for (let ms = 0; ms < 1000; ms += 20) setTimeout(() => { if (mirror.readyState || ms === 980) resolve() }, ms)
    })

    // A destroy or a re-entered toggle can land inside that wait. Binding anyway would leave listeners
    // and a Media Session handler pointing at a dead session for the rest of the page's life.
    if (destroyed || session !== mine) {
      mirror.removeEventListener('play', onBootPlay)
      mirror.remove()
      return
    }

    mirror.removeEventListener('play', onBootPlay)
    listen(mirror)
    if (bootPlaying) suppressNextMirrorPlay(mirror)

    if (mode === 'burn-in') {
      // No window to open: the browser's own control does that, on the element now on screen.
      if (video.paused && !mirror.paused) {
        bootPause = mirror
        mirror.pause()
      }
      options.onBurnedInChange?.(true)
      return
    }

    await mirror.requestPictureInPicture()
    if (session === mine) hidePicture()
  }

  const toggle = async () => {
    if (destroyed || busy) return
    busy = true
    try {
      if (active()) {
        if (mode === 'burn-in') {
          teardown()
          options.onBurnedInChange?.(false)
          return
        }
        await document.exitPictureInPicture().catch(() => {})
        return
      }
      if (isAppleWebKit()) {
        if (document.pictureInPictureElement === video) return await document.exitPictureInPicture()
        // Safari draws a text track of the video in its window, and a page behind another app draws nothing there. The
        // window shows the picture as it is in the file, though.
        if (video.videoWidth && !pictures.has(video)) return void await video.requestPictureInPicture()
      }
      // another element, including our own last mirror, may still hold the single slot
      if (mode !== 'burn-in' && document.pictureInPictureElement) {
        await document.exitPictureInPicture().catch(() => {})
      }

      try {
        await enter()
      } catch (error) {
        // There is nowhere left to fall back TO. The old fallback called the React layer's own
        // toggle, which is this function, so an unsupported browser recursed until the stack blew.
        console.warn('subtitle compositing for picture in picture failed', error)
        teardown()
        if (mode === 'burn-in') options.onBurnedInChange?.(false)
      }
    } finally {
      busy = false
    }
  }

  const taken = mode === 'window' ? takeOver() : undefined
  if (taken) {
    session = taken
    // the last frame of the video before would otherwise stay up until this one has a frame
    taken.context.fillRect(0, 0, taken.composite.width, taken.composite.height)
    taken.push()
    start()
    listen(taken.mirror)
    hidePicture()
  }

  return {
    toggle,
    mode,
    destroy: () => {
      destroyed = true
      if (mode === 'window' && active()) {
        const held = detach()!
        restore?.()
        return handOver(held)
      }
      teardown()
      if (mode === 'burn-in') options.onBurnedInChange?.(false)
    },
  }
}
