import { softwareFrame, softwareSurfaces, videoSize } from './video-surface'
import type { ASSEvent } from 'jassub/dist/worker/util'
import type { Attachment, SubtitleFragment, TrackFlags } from 'libav-wasm/build/worker'
import type JASSUB from 'jassub'
import type { PgsSubtitleRenderer } from './pgs-renderer'
import type { Look, SubtitleCue, SubtitleFontPreset } from './subtitle-format'

import { defaultSubtitles } from '../language'
import { isPlainText } from './subtitle-convert'
import { parseSubtitleCues } from './subtitle-cues'
import { applyDialogueFontOverride, assCue, lookOf, parseAssScript, stripAssFormatting } from './subtitle-format'
import { needsSystemFonts } from './subtitle-fonts'

export type SubtitleStream = { streamIndex: number, title: string, language: string, flags: TrackFlags }

/** -1 turns subtitles off. It empties the track and matches no header, so nothing is set. */
export const SUBTITLES_OFF = -1

/** How many lines a track has, and how many of them have a letter that the renderer draws as a box. */
type LineCount = { lines: number, boxes: number }
type SubtitleHeaderPart = LineCount & {
  type: 'header', streamIndex: number, content: string, eventsContent: string, styles: Map<string, number>, looks: Map<number, Look>
}
type SubtitleDialoguePart = { type: 'dialogue', streamIndex: number, assEvent: ASSEvent }

export type SubtitleRendererOptions = {
  video: HTMLVideoElement
  /**
   * Where the subtitle surface is mounted.
   *
   * A container, not the canvas itself. From jassub 2 the canvas belongs to the renderer: the
   * constructor transfers it to a worker, which an element accepts exactly once for its whole life,
   * and `destroy()` removes it from the document. Neither is survivable for an element someone else
   * owns, and this pipeline is rebuilt in place on an audio track change and on an element recovery.
   * So one canvas is created here per jassub instance, inside this container.
   *
   * The live canvas is `container.querySelector('canvas')`, and it is replaced on every rebuild.
   */
  container: HTMLElement
  workerUrl: string
  /**
   * The SIMD build, `jassub-worker-modern.wasm`. Used wherever relaxed SIMD is available and the device
   * reports more than 2 GB of memory.
   */
  wasmUrl: string
  /**
   * The script that runs `wasmUrl`, `jassub-worker-modern.js` from the same jassub version, since each wasm
   * build has its own. The worker imports it and starts its threads from it, so it is a same-origin url.
   */
  wasmWorkerUrl: string
  /**
   * The non-SIMD build, `jassub-worker.wasm`, for anything without relaxed SIMD or with 2 GB of memory or less.
   *
   * Optional in practice as well as in the type, unlike under jassub 1: v2 defaults both wasm urls to
   * its own files resolved against `import.meta.url`, so leaving this unset degrades to whatever the
   * bundler emitted rather than failing outright.
   */
  legacyWasmUrl?: string
  /** The script that runs `legacyWasmUrl`, `jassub-worker.js`. Pass both or neither. */
  legacyWasmWorkerUrl?: string
  /**
   * Fallback face for `liberation sans`. Without it jassub falls back to whatever the wasm build embeds.
   *
   * May be relative: it is resolved against the document before the worker sees it, for the reason
   * given on `workerFetched`.
   */
  defaultFontUrl?: string
  /**
   * Noto Sans JP, `@banou/media-player/noto-sans-jp.otf`, for Japanese text the file's own fonts cannot draw.
   *
   * Fetched only once a line on the selected track holds CJK text, after `defaultFontUrl`. It draws only the
   * glyphs `liberation sans` lacks, so a url that fails to load leaves those as boxes and changes nothing
   * else. May be relative, as `defaultFontUrl`.
   */
  cjkFontUrl?: string
  /** Shows the selected track as page text: every one, or with `plain` only those that were made of plain text. */
  simpleMode?: boolean | 'plain'
  /** Maximum ASS/libass render height in pixels (`0` or omitted leaves JASSUB uncapped/default). */
  maxRenderHeight?: number
  /** Optional dialogue font-family override preset (`'none'` keeps the track's own fonts). */
  dialogueFont?: SubtitleFontPreset
  /** Optional font URLs for dialogue override presets (`gandhi`, `noto`, `roboto`). */
  overrideFonts?: Partial<Record<Exclude<SubtitleFontPreset, 'none'>, string>>
  /** The tracks of the file. The renderer shows the one `defaultSubtitles` finds among them until another is selected. */
  onStreams?: (streams: SubtitleStream[]) => void
  /**
   * The lines to show as page text, whenever they change: those of the selected track in simple mode, and in any mode
   * those of a track that is `textOnly`: one with letters that no font has, which in a styled track have to be in most
   * lines, or any track the renderer cannot start with. The surface is hidden meanwhile. Without this option the
   * renderer draws the first kind with a box for each of those letters, and the second kind is not shown.
   */
  onSimpleCues?: (cues: SubtitleCue[], textOnly: boolean) => void
}

/**
 * A url the WORKER will fetch, resolved against the document first.
 *
 * A relative url handed to the worker resolves against the worker's own url inside it, which is not
 * the document's. For the wasm that fails loudly. For the fallback font it fails in SILENCE: libass
 * is left with no face to draw with, so the track renders nothing at all and the picture simply has
 * no subtitles on it, with no error anywhere to say why.
 *
 * `workerUrl` is deliberately not passed through here. `new Worker()` is called on the main thread,
 * where a relative url already resolves against the document.
 */
const workerFetched = (url: string | undefined) =>
  url === undefined ? undefined : new URL(url, document.baseURI).toString()

// a line can begin before the first picture, where a recording was cut
const convertTimestamp = (ms: number) => new Date(Math.max(0, ms)).toISOString().slice(11, 22)

/**
 * jassub's libass has no system font fallback (`ASS_FONTPROVIDER_NONE`): a glyph the style's face lacks
 * is looked for in the default family and nowhere else, and `liberation sans` has no CJK at all. Releases
 * set song lyrics in a Latin-only font and rely on the player's fallback, so without the CJK face a line
 * of hiragana draws as a row of empty boxes. That face carries `liberation sans` as a second family name
 * (scripts/cjk-font.py), and libass takes the first face of a family that has the glyph, so it is loaded
 * after the default face and is never made the default itself.
 */
const CJK_TEXT = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/

/**
 * How many styles libass keeps in front of the ones the file declares.
 *
 * `ass_new_track` always allocates its own "Default" at index 0 before parsing a line of the header,
 * so the file's first style lands at 1. That number is what an event's `Style` field holds: libass
 * reads it as an index into the track's style list and nothing else. `subtitle-scale.browser.test.tsx`
 * is what pins this, by measuring the rendered text against what libass itself draws.
 */
const LIBASS_OWN_STYLES = 1

const headerStyles = (content: string) => {
  const { style } = parseAssScript(content).styles
  return {
    // a duplicated name resolves to the LAST one, the way libass's own lookup scans the list backwards
    styles: new Map(style.map(({ Name }, index) => [Name, index + LIBASS_OWN_STYLES])),
    looks: new Map(style.map((style, index) => [index + LIBASS_OWN_STYLES, lookOf(style)])),
  }
}

/**
 * The index libass will resolve this event's style to.
 *
 * `ASSEvent.Style` is written straight through to an `int`, so handing it a style NAME stores 0,
 * which is libass's own default: Arial at size 18, with margins and a drop shadow of its own.
 * Subtitles still appear, in a face and a size the file never asked for. jassub 1 typed the field as
 * a string, which is what made that easy to do; jassub 2 types it `number` and agrees with libass,
 * but the resolution still has to happen somewhere and this is it.
 *
 * Falling back to the header's own "Default", then to 0, is what libass does for a name it cannot
 * find. The leading-`*` strip and the case fold on "Default" are its normalisation, kept so a
 * `*Default` written by an older tool resolves here too.
 */
const styleIndex = (header: SubtitleHeaderPart, name: string) => {
  const stripped = name.replace(/^\*+/, '')
  const key = stripped.toLowerCase() === 'default' ? 'Default' : stripped
  return header.styles.get(key) ?? header.styles.get('Default') ?? 0
}

/**
 * `\r?\n`, not `\r\n`: an ASS header muxed straight out of a matroska file uses CRLF, but one libav
 * CONVERTED from another format (an srt track, most commonly) is LF only, and requiring CRLF rejected it.
 *
 * Returns null rather than throwing. A header this cannot read is a reason to have no subtitles, and it
 * used to be a reason to have no VIDEO: the throw crossed pushFragments into startPlayback's try, so one
 * unreadable track failed the whole file with "playback failed".
 */
const toHeaderPart = (fragment: SubtitleFragment & { type: 'header' }): SubtitleHeaderPart | null => {
  const eventsContent = fragment.content.match(/\r?\n\[Events\]\r?\nFormat: (.*)/)?.[0]
  if (!eventsContent) {
    console.warn(`subtitle stream ${fragment.streamIndex} has no Events format, ignoring the track`)
    return null
  }
  // the style FFmpeg gives a text track it converts: at -1 libass takes the direction of a line from its text
  const content = fragment.content.replace(/^(; Script generated by FFmpeg\/[^]*^Style: .*,)1$/m, '$1-1')
  return { type: 'header', streamIndex: fragment.streamIndex, content, eventsContent, ...headerStyles(content), lines: 0, boxes: 0 }
}

const toDialoguePart = (header: SubtitleHeaderPart, fragment: SubtitleFragment & { type: 'dialogue' }): SubtitleDialoguePart => {
  const [dialogueIndexString, layer, , , , , , effect] = fragment.content.split(',')
  const dialogueIndex = Number(dialogueIndexString)
  const start = convertTimestamp(fragment.start)
  const end = convertTimestamp(fragment.end)
  const rest = fragment.content.replace(`${dialogueIndex},${layer},`, '')
  const dialogueContent = `Dialogue: ${layer},${start},${end},${rest}`
  const event = parseAssScript(`${header.eventsContent}\r\n${dialogueContent}`).events.dialogue[0]
  if (!event) throw new Error('dialogue event is undefined')
  return {
    type: 'dialogue',
    streamIndex: fragment.streamIndex,
    assEvent: {
      Name: event.Name ?? '',
      // as it is written, since ass-compiler takes it apart and libass reads `Banner;5;0;50` itself
      Effect: effect ?? '',
      Layer: event.Layer,
      MarginL: event.MarginL,
      MarginR: event.MarginR,
      MarginV: event.MarginV,
      Style: styleIndex(header, event.Style),
      Text: event.Text.raw,
      Start: event.Start * 1000,
      Duration: (event.End - event.Start) * 1000,
      ReadOrder: dialogueIndex,
    },
  }
}

const isBoxed = (text: string) => needsSystemFonts(stripAssFormatting(text))

const countLines = (script: string): LineCount => {
  const texts = [...script.matchAll(/^Dialogue:(?:[^,\n]*,){9}(.*)/gm)].map(([, text]) => text!)
  return { lines: texts.length, boxes: texts.filter(isBoxed).length }
}

export type SubtitleRenderer = ReturnType<typeof createSubtitleRenderer>

const toSimpleCue = ({ looks }: SubtitleHeaderPart, { Start, Duration, Text, Style }: ASSEvent) =>
  assCue(Start / 1000, (Start + Duration) / 1000, Text, looks.get(Style))

const isMonotonicFrom = (cues: readonly SubtitleCue[], floor: number): boolean => {
  let prev = floor
  for (const cue of cues) {
    if (cue.start < prev) return false
    prev = cue.start
  }
  return true
}

const mergeSortedCues = (existing: readonly SubtitleCue[], added: SubtitleCue[]): SubtitleCue[] => {
  if (!added.length) return existing as SubtitleCue[]
  const lastExisting = existing.length ? existing[existing.length - 1]!.start : Number.NEGATIVE_INFINITY
  if (isMonotonicFrom(added, lastExisting)) {
    return [...existing, ...added]
  }
  added.sort((a, b) => a.start - b.start)
  const merged: SubtitleCue[] = []
  let i = 0
  let j = 0
  while (i < existing.length && j < added.length) {
    if (existing[i]!.start <= added[j]!.start) merged.push(existing[i++]!)
    else merged.push(added[j++]!)
  }
  while (i < existing.length) merged.push(existing[i++]!)
  while (j < added.length) merged.push(added[j++]!)
  return merged
}

export const createSubtitleRenderer = (options: SubtitleRendererOptions) => {
  const { video, container, workerUrl } = options
  const wasmUrl = workerFetched(options.wasmUrl)!
  const wasmWorkerUrl = workerFetched(options.wasmWorkerUrl)!
  const legacyWasmUrl = workerFetched(options.legacyWasmUrl)
  const legacyWasmWorkerUrl = workerFetched(options.legacyWasmWorkerUrl)
  const defaultFontUrl = workerFetched(options.defaultFontUrl)
  const cjkFontUrl = workerFetched(options.cjkFontUrl)
  let cjkFontRequested = false
  let defaultFontLoaded: Promise<unknown> = Promise.resolve()
  type JassubSession = { canvas: HTMLCanvasElement, instance?: JASSUB, ready: Promise<JASSUB>, cancelled: boolean }
  let jassub: JassubSession | undefined
  let attachments: [string, Uint8Array][] = []
  const headers = new Map<number, SubtitleHeaderPart>()
  const streams: SubtitleStream[] = []
  const dialogues = new Map<number, Map<string, SubtitleDialoguePart>>()
  const simpleCuesByStream = new Map<number, SubtitleCue[]>()
  let externalSimpleCues: { raw: string, cues: SubtitleCue[] } | null = null
  let simpleEmitQueued = false
  let selected: number | undefined
  let externalAss: string | null = null
  let externalSup: Uint8Array | null = null
  let pgsLoading: Promise<PgsSubtitleRenderer> | null = null
  let pgsRenderer: PgsSubtitleRenderer | null = null
  const pgsStreams = new Set<number>()
  const pgsPackets = new Map<number, Array<{ pts: number, bytes: Uint8Array }>>()
  const sameBytes = (a: Uint8Array, b: Uint8Array) => {
    if (a.byteLength !== b.byteLength) return false
    for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false
    return true
  }
  let externalCount: LineCount = { lines: 0, boxes: 0 }
  let timeOffset = 0
  let maxRenderHeight = Number.isFinite(options.maxRenderHeight) && (options.maxRenderHeight ?? 0) > 0
    ? Math.round(options.maxRenderHeight!)
    : 0
  let defaultMaxRenderHeight = 2160
  let defaultPrescaleHeightLimit = 1080
  let dialogueFont: SubtitleFontPreset = options.dialogueFont ?? 'none'
  let simpleLook = options.simpleMode ?? false
  let textOnly = false
  /** The track on is page text: by the viewer's choice of look, or because it can be nothing else. */
  let simpleMode = simpleLook === true
  /** The scripts no renderer could start with. */
  const undrawable = new Set<string>()
  let onStreams = options.onStreams
  const onSimpleCues = options.onSimpleCues
  /**
   * Terminal, unlike a null `jassub`.
   *
   * `pushFragments` boots on the first header it sees and tests `!jassub` to decide, so a fragment
   * that lands after teardown (a demuxer read resolving into a torn-down pipeline, which is ordinary
   * on the `./engine` surface) would start a SECOND worker with a second canvas inside a container
   * nobody is watching any more. The live canvas is found with `querySelector`, so the stale one
   * would win and picture in picture would composite a surface that is never painted again.
   */
  let destroyed = false

  const rendererFailed = (error: unknown) => { console.warn('the subtitle renderer failed', error) }
  // a renderer that never started is reported once, by `bootJassub`, not again by everything that waited on it
  const startFailed = () => undefined

  /**
   * Run something against the worker, once there is a worker to run it against.
   *
   * `instance.renderer` is assigned by the promise `ready` resolves, so nothing can be called before
   * then and a call made too early throws on `undefined`. Ordering after that is free rather than
   * something this has to arrange: abslink posts each call synchronously from its proxy's `apply`
   * trap, and the worker runs the method synchronously in its own message handler, so calls land in
   * the order they were made whether or not each one is awaited. Reactions registered on one
   * already-settled promise also run in registration order, so this preserves it too.
   *
   * The identity check is what stops a teardown that happened during the boot from talking to a
   * worker that is on its way out.
   *
   * `run` RETURNS its calls rather than dropping them. Every proxied call is a promise that rejects
   * when the worker throws, which libass does on a header it will not take and once it is over its
   * glyph or memory limit, and a dropped one surfaces as a bare `unhandledrejection` in the host app
   * with nothing naming subtitles in it.
   */
  const onRenderer = (run: (renderer: JASSUB['renderer']) => unknown) => {
    const session = jassub
    if (!session) return
    void session.ready
      .then((instance) => (jassub === session ? run(instance.renderer) : undefined), startFailed)
      .catch(rendererFailed)
  }

  let repaintQueued = false
  /**
   * Ask for one frame.
   *
   * jassub 2 draws only from `requestVideoFrameCallback`, so a PAUSED video presents no frames and
   * nothing repaints. Anything that changes what libass would draw has to ask for a frame itself, or
   * a track switch and a seek while paused both leave the previous line on screen until playback
   * resumes. jassub 1 needed none of this because the 100ms `setCurrentTime` tick this replaces
   * redrew unconditionally.
   *
   * Coalesced through a microtask because events arrive in bursts of hundreds and one frame covers
   * the whole burst. The burst is synchronous, so the microtask always runs after all of it, and a
   * playing video therefore costs at most one extra draw per burst.
   */
  const repaint = (force = true) => {
    if (repaintQueued) return
    repaintQueued = true
    queueMicrotask(() => {
      repaintQueued = false
      const session = jassub
      // `videoWidth` is 0 until metadata arrives, and asking jassub to draw then sizes its surface to
      // nothing. Nothing else is required: this deliberately does NOT skip the draw when the element
      // is playing. "Playing" is not "presenting frames", and the gap between them is exactly where
      // subtitles get stuck. A torrent-backed source whose SourceBuffer runs dry keeps `paused` false
      // while presenting nothing, so a viewer who turns subtitles off mid-stall would watch the line
      // stay on screen until the buffer refilled. One forced draw per change is far cheaper than
      // reasoning about which stalls count.
      const { width, height } = videoSize(video)
      if (!session || !width || !height) return
      void session.ready
        .then((instance) => {
          if (jassub !== session) return undefined
          // Never exactly 0: from 2.5.30 jassub redraws for a colour space it learns late only `if (this._lastDrawTime)`,
          // so a picture paused at the start kept its unconverted colours. libass rounds to the millisecond.
          const mediaTime = video.currentTime || Number.MIN_VALUE
          // jassub redoes a draw asked for while one is in flight without its repaint flag, and libass then reports no
          // change for a track that is gone, nor for a line that was off and is back
          const dropped = force && instance.busy
          return Promise.all([
            instance.manualRender({ expectedDisplayTime: performance.now(), width, height, mediaTime }, force),
            dropped && instance.renderer._draw(mediaTime + instance.timeOffset, true),
          ])
        }, startFailed)
        .catch(rendererFailed)
    })
  }

  /**
   * Sizes the surface to the video's box again. jassub does that only from a ResizeObserver of the page's realm, which
   * runs with the page's rendering, so it misses a video that moved into a picture in picture window while the page is
   * hidden.
   */
  const relayout = () => {
    const session = jassub
    if (!session) return
    void session.ready
      .then((instance) => (jassub === session ? instance.resize() : undefined), startFailed)
      .catch(rendererFailed)
  }

  let screen: MediaQueryList | undefined
  /** The video keeps its box when the window goes to a sharper screen, so nothing else tells of it. */
  const watchScreen = () => {
    screen?.removeEventListener('change', watchScreen)
    screen = matchMedia(`(resolution: ${devicePixelRatio}dppx)`)
    screen.addEventListener('change', watchScreen)
    relayout()
  }
  watchScreen()

  /**
   * The element events that change what should be on screen without presenting a frame.
   *
   * `loadedmetadata` is the one that is easy to miss and fatal to leave out: the first subtitle
   * fragments arrive BEFORE the element has parsed metadata, so the repaint they ask for is skipped
   * for having no `videoWidth` to size a surface from, and if nothing asks again a paused player
   * shows no subtitles at all. `seeked` covers scrubbing while paused, and `pause` covers landing on
   * a frame whose line arrived after it was presented.
   */
  const hasFrames = typeof video.requestVideoFrameCallback === 'function'
  const REPAINT_ON = ['loadedmetadata', 'seeked', 'pause', softwareFrame]
  if (!hasFrames && !softwareSurfaces.has(video)) REPAINT_ON.push('loadeddata', 'resize', 'timeupdate')
  const onRepaintEvent = (event: Event) => repaint(event.type !== softwareFrame || video.paused)

  /** Lets go of the renderer. The next track to draw starts another. */
  const dropJassub = () => {
    const session = jassub
    jassub = undefined
    cjkFontRequested = false
    for (const type of REPAINT_ON) video.removeEventListener(type, onRepaintEvent)
    if (!session) return
    session.cancelled = true
    // jassub removes its own canvas at the top of destroy(), before it awaits anything, so the
    // element is gone synchronously. The rest is a worker round trip that a dead worker never
    // answers, which is why nothing here waits for it.
    if (session.instance) void session.instance.destroy().catch(() => {})
    else session.canvas.remove()
  }

  const bootJassub = (subContent: string, rawScript = subContent) => {
    const bootFailed = (error: unknown) => {
      rendererFailed(error)
      dropJassub()
      undrawable.add(rawScript)
      showTrack()
    }
    const canvas = document.createElement('canvas')
    canvas.dataset.pending = ''
    if (simpleMode) canvas.style.display = 'none'
    container.append(canvas)
    const initialAttachments = attachments
    const session: JassubSession = { canvas, cancelled: false, ready: undefined as unknown as Promise<JASSUB> }
    const cancelled = new Error('Subtitle renderer cancelled')
    session.ready = import('jassub').then(async ({ default: JassubCtor }) => {
      if (session.cancelled || jassub !== session || destroyed) throw cancelled
      const gandhiFontUrl = workerFetched(options.overrideFonts?.gandhi)
      const notoFontUrl = workerFetched(options.overrideFonts?.noto) ?? cjkFontUrl
      const robotoFontUrl = workerFetched(options.overrideFonts?.roboto)
      const instance = new JassubCtor({
        canvas,
        subContent,
        timeOffset: -timeOffset,
        ...(maxRenderHeight > 0 ? { maxRenderHeight, prescaleHeightLimit: maxRenderHeight } : {}),
        workerUrl,
        modernWasmUrl: wasmUrl,
        modernWasmWorkerUrl: wasmWorkerUrl,
        ...legacyWasmUrl ? { wasmUrl: legacyWasmUrl } : {},
        ...legacyWasmWorkerUrl ? { wasmWorkerUrl: legacyWasmWorkerUrl } : {},
        fonts: initialAttachments.map(([, data]) => data),
        availableFonts: {
          ...Object.fromEntries(initialAttachments),
          ...(defaultFontUrl ? { 'liberation sans': defaultFontUrl } : {}),
          ...(gandhiFontUrl ? { 'gandhi sans': gandhiFontUrl } : {}),
          ...(notoFontUrl ? { 'noto sans': notoFontUrl } : {}),
          ...(robotoFontUrl ? { roboto: robotoFontUrl } : {}),
        },
        // jassub 2 defaults this to 'local', which asks the browser for the local-fonts permission
        // the first time libass reports a face it does not have. The container ships its own fonts
        // and a player has no business raising that prompt.
        queryFonts: false,
      })
      if (maxRenderHeight === 0) {
        defaultMaxRenderHeight = instance.maxRenderHeight
        defaultPrescaleHeightLimit = instance.prescaleHeightLimit
      }
      session.instance = instance
      // Without frame callbacks, drive manualRender from media events. An audio-only
      // element also needs this path when we decode the picture ourselves.
      if (!hasFrames || softwareSurfaces.has(video)) {
        canvas.style.cssText += ';position:absolute;inset:0;width:100%;height:100%'
      } else void instance.setVideo(video).catch(startFailed)
      // jassub does not say that its worker cannot be loaded: `ready` then never settles.
      const unloaded = new Promise<never>((_, reject) => {
        instance._worker.addEventListener('error', () => reject(new Error('Could not run ' + workerUrl)), { once: true })
      })
      await Promise.race([instance.ready, unloaded])
      return instance
    })
    jassub = session
    // Cleared once the worker has booted: in Firefox, copying a transferred canvas while its worker
    // starts blocks the page for 10 s on OffscreenCanvasDisplayHelper::GetSurfaceSnapshot.
    void session.ready.then(() => {
      if (jassub === session) delete canvas.dataset.pending
      // libass starts with the first track, and one bad script is enough to end it before it can draw any other
    }, (error) => {
      if (session.cancelled) return
      canvas.remove()
      ;(jassub === session ? bootFailed : rendererFailed)(error)
    })
    for (const type of REPAINT_ON) video.addEventListener(type, onRepaintEvent)
    /*
     * The default face is the one font jassub loads LAZILY. Attachments are handed to the constructor
     * and `ready` waits for them, but `availableFonts` is consulted only when libass reports a
     * missing face part way through a draw, and the fetch that follows lands after the frame that
     * needed it. Driven by rVFC the next frame picks it up and the cost is one frame of unstyled
     * text; PAUSED there is no next frame, so the first line stays unpainted until the viewer presses
     * play. Measured as a RACE rather than a certainty: three runs of subtitle-header.browser.test.tsx
     * against one repaint scored two blank and one painted.
     *
     * `addFonts` is the fix because it is a signal rather than a delay: it resolves when the face is
     * in libass, which is the moment a repaint is worth asking for.
     */
    if (defaultFontUrl) {
      onRenderer((renderer) => {
        defaultFontLoaded = Promise.resolve(renderer.addFonts([defaultFontUrl])).then(() => repaint(), rendererFailed)
      })
    }
    repaint()
  }

  const loadCjkFontFor = (lines: string[]) => {
    if (!cjkFontUrl || cjkFontRequested || !lines.some((line) => CJK_TEXT.test(line))) return
    cjkFontRequested = true
    onRenderer(async (renderer) => {
      await defaultFontLoaded
      await renderer.addFonts([cjkFontUrl])
      repaint()
    })
  }

  /** Whether the track that is on brings its own look, and with it the names of fonts that a film can carry. */
  const usesFonts = () => {
    const script = externalAss ?? headers.get(selected ?? SUBTITLES_OFF)?.content
    return script !== undefined && simpleLook !== true && !isPlainText(script)
  }

  /** Takes in the fonts of the film, also once lines are on that were drawn without them. */
  const pushAttachments = (incoming: Attachment[]) => {
    if (!incoming.length) return
    const fonts = incoming.map(({ filename, data }) => [filename, new Uint8Array(data)] as [string, Uint8Array])
    attachments = [...attachments, ...fonts]
    // what was page text for want of letters may be drawn now
    if (isTextOnly() !== textOnly) return showTrack()
    onRenderer(async (renderer) => {
      await renderer.addFonts(fonts.map(([, data]) => data))
      repaint()
    })
  }

  const buildStreamCues = (streamIndex: number): SubtitleCue[] => {
    const cached = simpleCuesByStream.get(streamIndex)
    if (cached) return cached
    const cues: SubtitleCue[] = []
    for (const part of dialogues.get(streamIndex)?.values() ?? []) {
      const cue = toSimpleCue(headers.get(streamIndex)!, part.assEvent)
      if (cue) cues.push(cue)
    }
    cues.sort((a, b) => a.start - b.start)
    simpleCuesByStream.set(streamIndex, cues)
    return cues
  }

  const getCues = (): SubtitleCue[] => {
    if (externalAss !== null) {
      if (externalSimpleCues?.raw !== externalAss) {
        externalSimpleCues = { raw: externalAss, cues: parseSubtitleCues(externalAss, 'ass') }
      }
      return externalSimpleCues.cues
    }
    return selected === undefined || selected === SUBTITLES_OFF ? [] : buildStreamCues(selected)
  }

  const emitSimpleCues = () => {
    if (!onSimpleCues || destroyed) return
    onSimpleCues(simpleMode ? getCues() : [], textOnly)
  }

  const scheduleSimpleEmit = () => {
    if (simpleEmitQueued || !onSimpleCues || !simpleMode || destroyed) return
    simpleEmitQueued = true
    queueMicrotask(() => {
      simpleEmitQueued = false
      emitSimpleCues()
    })
  }

  /**
   * Whether the selected track can only be page text, which has the system's fonts. Plain text loses nothing by it, so one letter is enough. A
   * styled track does: there it takes most of the lines, and a film without fonts, or a file beside it, which cannot bring any.
   */
  const isTextOnly = () => {
    const header = headers.get(selected ?? SUBTITLES_OFF)
    const script = externalAss ?? header?.content
    if (!onSimpleCues || script === undefined) return false
    const { lines, boxes } = externalAss === null ? header! : externalCount
    return undrawable.has(script)
      || (simpleLook === 'plain' && isPlainText(script))
      || (boxes > 0 && (isPlainText(script) || (boxes > lines / 2 && (externalAss !== null || !attachments.length))))
  }

  /** Decides whether the renderer or the page shows the selected track. */
  const updateLook = () => {
    textOnly = isTextOnly()
    simpleMode = simpleLook === true || textOnly
    if (jassub) jassub.canvas.style.display = simpleMode ? 'none' : ''
    emitSimpleCues()
  }

  /** Lazily initializes the PGS/SUP bitmap renderer on first use. */
  const ensurePgsRenderer = (): Promise<PgsSubtitleRenderer> => {
    if (destroyed) return Promise.reject(new Error('Subtitle renderer destroyed'))
    if (pgsRenderer) return Promise.resolve(pgsRenderer)
    pgsLoading ??= import('./pgs-renderer').then(({ createPgsSubtitleRenderer }) => {
      if (destroyed) throw new Error('Subtitle renderer destroyed')
      const created = createPgsSubtitleRenderer({ video, container, offset: timeOffset })
      pgsRenderer = created
      return created
    }).catch((error) => {
      pgsLoading = null
      throw error
    })
    return pgsLoading
  }

  const isPgsActive = () => externalSup !== null || (selected !== undefined && pgsStreams.has(selected))

  const rawScriptOn = () => textOnly || externalSup !== null ? undefined : externalAss ?? headers.get(selected ?? SUBTITLES_OFF)?.content

  /** Shows the selected track, or none. The renderer starts with the first track it has to draw. */
  const showTrack = () => {
    if (isPgsActive()) {
      textOnly = false
      simpleMode = false
      if (jassub) jassub.canvas.style.display = 'none'
      onSimpleCues?.([], false)
      pgsRenderer?.setVisible(true)
      if (externalSup === null && selected !== undefined) {
        const streamIndex = selected
        const cached = pgsPackets.get(streamIndex)
        if (cached?.length) {
          void ensurePgsRenderer().then((renderer) => {
            if (destroyed || selected !== streamIndex || externalSup !== null) return
            renderer.clear()
            renderer.setOffset(timeOffset)
            renderer.setVisible(true)
            for (const packet of cached) renderer.pushPacket(packet.pts, packet.bytes)
          }).catch(rendererFailed)
        }
      }
      return
    }
    pgsRenderer?.setVisible(false)
    updateLook()
    const rawScript = rawScriptOn()
    const script = rawScript === undefined ? undefined : applyDialogueFontOverride(rawScript, dialogueFont)
    const events = textOnly ? [] : [...dialogues.get(selected ?? SUBTITLES_OFF)?.values() ?? []].map((part) => part.assEvent)
    if (jassub) {
      onRenderer((renderer) => {
        if (script === undefined) return renderer.removeAllEvents()
        return Promise.all([renderer.freeTrack(), renderer.setTrack(script), ...events.map((event) => renderer.createEvent(event))])
      })
    } else {
      if (script === undefined || rawScript === undefined || simpleMode || destroyed || undrawable.has(rawScript)) return
      bootJassub(script, rawScript)
      onRenderer((renderer) => Promise.all(events.map((event) => renderer.createEvent(event))))
    }
    if (!textOnly) loadCjkFontFor(externalAss === null ? events.map((event) => event.Text) : [externalAss])
    // outside the callback so that turning subtitles OFF while paused clears the picture too
    repaint()
  }

  /** Takes in the tracks of a file, which all come in its first batch, and starts with its default. */
  const addStreams = (fragments: SubtitleFragment[]) => {
    const known = streams.length
    for (const fragment of fragments) {
      if (fragment.type !== 'header' || headers.has(fragment.streamIndex) || pgsStreams.has(fragment.streamIndex)) continue
      const meta = fragment as SubtitleFragment & { codec?: string }
      if (meta.codec === 'hdmv_pgs_subtitle') {
        pgsStreams.add(fragment.streamIndex)
        const { streamIndex, title, language, flags } = fragment
        streams.push({ streamIndex, title, language, flags })
        continue
      }
      const header = toHeaderPart(fragment)
      if (!header) continue
      headers.set(fragment.streamIndex, header)
      const { streamIndex, title, language, flags } = fragment
      streams.push({ streamIndex, title, language, flags })
    }
    if (streams.length === known) return
    onStreams?.([...streams])
    if (selected === undefined && externalAss === null && externalSup === null) selected = streams[defaultSubtitles(streams)]!.streamIndex
    const rawScript = rawScriptOn()
    const script = rawScript === undefined ? undefined : applyDialogueFontOverride(rawScript, dialogueFont)
    if (script !== undefined && rawScript !== undefined && !jassub && !destroyed && !simpleMode && !isTextOnly()) bootJassub(script, rawScript)
  }

  const pushFragments = (fragments: SubtitleFragment[]) => {
    const incoming: ASSEvent[] = []
    const addedByStream = new Map<number, SubtitleCue[]>()
    let selectedSimpleChanged = false
    const prevSelected = selected
    addStreams(fragments)
    for (const fragment of fragments) {
      if (fragment.type === 'dialogue') {
        if (pgsStreams.has(fragment.streamIndex)) {
          const binary = (fragment as SubtitleFragment & { bytes?: Uint8Array }).bytes
          if (binary) {
            const ptsSeconds = fragment.start / 1000
            let packets = pgsPackets.get(fragment.streamIndex)
            if (!packets) {
              packets = []
              pgsPackets.set(fragment.streamIndex, packets)
            }
            const duplicate = packets.some((packet) => packet.pts === ptsSeconds && sameBytes(packet.bytes, binary))
            if (!duplicate) {
              packets.push({ pts: ptsSeconds, bytes: binary })
              if (selected === fragment.streamIndex && externalSup === null) {
                void ensurePgsRenderer().then((renderer) => {
                  if (!destroyed && selected === fragment.streamIndex && externalSup === null) {
                    renderer.setVisible(true)
                    renderer.pushPacket(ptsSeconds, binary)
                  }
                }).catch(rendererFailed)
              }
            }
          }
          continue
        }
        const header = headers.get(fragment.streamIndex)
        if (!header) continue
        let byLine = dialogues.get(fragment.streamIndex)
        if (!byLine) { byLine = new Map(); dialogues.set(fragment.streamIndex, byLine) }
        // Everything but the leading ReadOrder: a line libav converts from SubRip, WebVTT or mov_text
        // takes it from a counter in FFmpeg's decoder, so the same cue read again after a seek comes
        // back under a new one. The cost: an ASS line repeating another in every other field draws
        // once, where libass draws both.
        const key = `${fragment.start},${fragment.end},${fragment.content.slice(fragment.content.indexOf(',') + 1)}`
        if (byLine.has(key)) continue
        const part = toDialoguePart(header, fragment)
        byLine.set(key, part)
        header.lines++
        if (isBoxed(part.assEvent.Text)) header.boxes++
        if (simpleCuesByStream.has(fragment.streamIndex)) {
          const cue = toSimpleCue(header, part.assEvent)
          if (cue) {
            let bucket = addedByStream.get(fragment.streamIndex)
            if (!bucket) { bucket = []; addedByStream.set(fragment.streamIndex, bucket) }
            bucket.push(cue)
            if (fragment.streamIndex === selected) selectedSimpleChanged = true
          }
        } else if (simpleMode && fragment.streamIndex === selected && toSimpleCue(header, part.assEvent)) {
          selectedSimpleChanged = true
        }
        if (selected === fragment.streamIndex) incoming.push(part.assEvent)
      }
    }
    for (const [streamIndex, added] of addedByStream) {
      simpleCuesByStream.set(streamIndex, mergeSortedCues(simpleCuesByStream.get(streamIndex)!, added))
    }
    if (isTextOnly() !== textOnly) return showTrack()
    if (simpleMode && (selectedSimpleChanged || selected !== prevSelected)) {
      scheduleSimpleEmit()
    }
    if (!incoming.length || !jassub || textOnly) return
    // one hop for the whole burst rather than one per event
    onRenderer((renderer) => Promise.all(incoming.map((event) => renderer.createEvent(event))))
    loadCjkFontFor(incoming.map((event) => event.Text))
    repaint()
  }

  const selectStream = (streamIndex: number | undefined) => {
    const next = streamIndex ?? SUBTITLES_OFF
    if (externalAss === null && externalSup === null && next === selected) return
    externalAss = null
    externalSup = null
    selected = next
    pgsRenderer?.clear()
    showTrack()
  }

  const setExternalTrack = (assContent: string) => {
    if (destroyed || (externalSup === null && externalAss === assContent)) return
    externalSup = null
    externalAss = assContent
    externalCount = countLines(assContent)
    selected = SUBTITLES_OFF
    pgsRenderer?.clear()
    showTrack()
  }

  const setExternalSupTrack = (bytes: Uint8Array) => {
    if (destroyed || externalSup === bytes) return
    externalAss = null
    externalSup = bytes
    selected = SUBTITLES_OFF
    showTrack()
    void ensurePgsRenderer().then((renderer) => {
      if (destroyed || externalSup !== bytes) return
      renderer.setOffset(timeOffset)
      renderer.setVisible(true)
      renderer.loadSup(bytes)
    }).catch(rendererFailed)
  }

  const clearExternalTrack = () => {
    if (externalAss !== null || externalSup !== null) selectStream(undefined)
  }

  const setTimeOffset = (offsetSeconds: number) => {
    const next = Number.isFinite(offsetSeconds) ? offsetSeconds : 0
    if (next === timeOffset) return
    timeOffset = next
    pgsRenderer?.setOffset(timeOffset)
    if (jassub?.instance) {
      // jassub evaluates `_draw(mediaTime + timeOffset)`, so delaying cues by +offset needs -offset.
      jassub.instance.timeOffset = -timeOffset
      if (!simpleMode) repaint()
    }
  }

  const setSimpleMode = (look: boolean | 'plain') => {
    // no early return for the same value: the page may still show the lines of the pipeline before this one
    simpleLook = look
    if (!jassub || isTextOnly() !== textOnly) return showTrack()
    updateLook()
    repaint()
  }

  const setMaxRenderHeight = (height: number) => {
    const next = Number.isFinite(height) && height > 0 ? Math.round(height) : 0
    if (next === maxRenderHeight) return
    maxRenderHeight = next
    const session = jassub
    if (!session) return
    void session.ready.then((instance) => {
      if (jassub !== session) return
      instance.maxRenderHeight = next > 0 ? next : defaultMaxRenderHeight
      instance.prescaleHeightLimit = next > 0 ? next : defaultPrescaleHeightLimit
      return instance.resize(true)
    }, startFailed).catch(rendererFailed)
  }

  const setDialogueFont = (preset: SubtitleFontPreset) => {
    if (preset === dialogueFont) return
    dialogueFont = preset
    if (preset === 'noto' && cjkFontUrl && !cjkFontRequested && jassub) {
      cjkFontRequested = true
      onRenderer(async (renderer) => {
        await defaultFontLoaded
        await renderer.addFonts([cjkFontUrl])
        if (!simpleMode && !textOnly) showTrack()
      })
      return
    }
    if (!simpleMode && !textOnly && jassub) showTrack()
  }

  return {
    usesFonts,
    pushAttachments,
    pushFragments,
    selectStream,
    setExternalTrack,
    setExternalSupTrack,
    clearExternalTrack,
    setTimeOffset,
    setMaxRenderHeight,
    setDialogueFont,
    setSimpleMode,
    relayout,
    getStreams: () => [...streams],
    getSelectedStream: () => selected,
    getCues,
    setOnStreams: (cb: (streams: SubtitleStream[]) => void) => { onStreams = cb },
    destroy: () => {
      destroyed = true
      screen?.removeEventListener('change', watchScreen)
      if (simpleMode) onSimpleCues?.([], false)
      simpleCuesByStream.clear()
      externalSimpleCues = null
      pgsPackets.clear()
      pgsRenderer?.destroy()
      pgsRenderer = null
      dropJassub()
    },
  }
}
