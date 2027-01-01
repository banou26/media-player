import { showHdrAsSdr } from './hdr-video'
import { createSoftwareVideo } from './software-video'
import { silentFragment, silentInit, silentMime } from './silent-audio'
import type { Attachment, AudioStream, SubtitleFragment } from 'libav-wasm/build/worker'

import { addBlackPicture, isUnheard } from '@banou/ponyfill/black-picture'
import { MediaSource } from '@banou/ponyfill/media-source'

import { addHole, decodeBehindHole, groupKeeper, groupOf, longSamples } from './fragment'
import { decodingInfo, detailsOf } from './media-details'
import { getTimeRanges, updateSourceBuffer } from './source-buffer'
import { createSubtitleRenderer, SUBTITLES_OFF } from './subtitles'
import { fileTurns } from './video-surface'
import { labelledError } from '../labels'
import { isAppleWebKit } from '../utils/apple'
import { isChromiumEngine } from '../utils/chromium'
import { isBusy } from '../utils/source'
import type { LabelledError } from '../labels'
import type { FilmInit, MediaDetails } from './media-details'
import type { SubtitleRenderer, SubtitleRendererOptions, SubtitleStream } from './subtitles'
import type { SubtitleCue } from './subtitle-cues'

export type { AudioStream }

/** A keyframe index entry: the byte offset a keyframe starts at, and the time it plays at. */
export type MediaIndex = { pos: number, timestamp: number }

/**
 * One named span of the timeline, in SECONDS.
 *
 * Chapters are not required to tile the duration: a container routinely declares a last chapter that
 * ends fractionally before the file does, and nothing guarantees the first starts at zero. Anything
 * drawing them has to treat the gaps as ordinary un-named time rather than assume full cover.
 *
 * libav also reports an `index`, dropped here the way `MediaIndex` drops it: array position already
 * carries it, and a caller supplying their own chapters should not have to number them.
 */
export type MediaChapter = { start: number, end: number, title: string }

/** Time span of a retained trailing buffered range on the MediaSource timeline, in seconds. */
export type BufferedRange = { from: number, to: number }

/**
 * Remuxer stream events emitted before opting into `bufferedEnd`, kept compatible with consumers whose
 * `onOutput` handles only `init`, `run`, `fragment`, and `end`. The optional `videoCodec` is the input
 * format reported in MediaDetails, such as `hevc` or `h264`.
 */
export type CorePlaybackOutput =
  | { type: 'init', data: ArrayBuffer, audioMimeType: string, audioStreamIndex: number, videoCodec?: string }
  | { type: 'run', pts: number, from: number, bufferedEnd?: BufferedRange }
  | { type: 'fragment', data: ArrayBuffer }
  | { type: 'end' }

/**
 * What the remuxer produced, in the order it was appended: the init segment and the input audio stream it carries,
 * a run at load and at every remuxer seek (`pts` is the timestampOffset its fragments are appended at, the same for
 * every run, and `from` the time the run starts at), each fragment, and either the end of the file once read or
 * `buffered-end` when an opted-in run merges into the retained EOF range advertised on `run.bufferedEnd`. The buffers
 * are playback's own and may be appended again, so a consumer copies what it keeps.
 */
export type PlaybackOutput =
  | CorePlaybackOutput
  | { type: 'buffered-end', from: number, to: number }

export type PlaybackOptions = {
  /** Prefer native MSE and fall back to planar software decoding by default. */
  videoDecode?: 'auto' | 'passthrough' | 'software'
  /** Already in its container, where playback adds what it draws right after it. */
  videoElement: HTMLVideoElement
  /**
   * The subtitle layer: after the video in the markup, or with a z-index. The renderer creates its own canvas inside it,
   * one per jassub instance.
   *
   * Renamed from `canvasElement` in the jassub 2 migration, deliberately: passing a canvas here now
   * means jassub transfers it to a worker and deletes it on teardown, so a caller that kept handing
   * over an element it owns has to see a type error rather than a runtime one.
   */
  subtitleContainer: HTMLElement
  read: (offset: number, size: number) => Promise<ArrayBuffer>
  length: number
  /** serves BOTH `libav.wasm` and `libav-jspi.wasm`; libav-wasm picks one on `WebAssembly.Suspending` */
  publicPath: string
  libavWorkerUrl: string
  jassubWorkerUrl: string
  jassubWasmUrl: string
  /** `jassub/dist/wasm/jassub-worker-modern.js`, the script that runs `jassubWasmUrl` */
  jassubWasmWorkerUrl: string
  /** jassub's non-SIMD build, for browsers without relaxed SIMD and devices with 2 GB of memory or less */
  jassubLegacyWasmUrl?: string
  /** `jassub/dist/wasm/jassub-worker.js`, the script that runs `jassubLegacyWasmUrl` */
  jassubLegacyWasmWorkerUrl?: string
  defaultFontUrl?: string
  cjkFontUrl?: string
  bufferSize?: number
  /**
   * How many seconds to load ahead of the playhead, 30 unless told otherwise. Asked each time, so it may change while the
   * film plays. More than 30 are loaded only as long as they are less than 100 MB.
   */
  loadAhead?: () => number
  audioStreamIndex?: number
  /**
   * Picks the audio stream from the file's own when `audioStreamIndex` names none, undefined for the default. A pick
   * other than the default makes the remuxer again before anything plays, since libav fixes its stream when it is made.
   */
  chooseAudioStream?: (streams: AudioStream[]) => number | undefined
  /**
   * Called once the file is open and the element can play. It is given `prepareSeek` for a film that starts elsewhere than
   * at its beginning: move the element there once that has loaded the place.
   */
  onReady?: (prepareSeek: (time: number) => Promise<void>) => void
  onError?: (error: unknown) => void
  onRecovered?: () => void
  onSeek?: (fraction: number) => void
  onSubtitleStreams?: (streams: SubtitleStream[]) => void
  simpleMode?: SubtitleRendererOptions['simpleMode']
  maxRenderHeight?: SubtitleRendererOptions['maxRenderHeight']
  dialogueFont?: SubtitleRendererOptions['dialogueFont']
  overrideFonts?: SubtitleRendererOptions['overrideFonts']
  onSimpleCues?: (cues: SubtitleCue[], textOnly: boolean) => void
  /** Lines from before the last jump were found, which `subtitleCues` gives from now on. */
  onEarlierLines?: () => void
  onAudioStreams?: (streams: AudioStream[], selected: number) => void
  onOutput?: (output: PlaybackOutput) => void
  /** Emit `run.bufferedEnd` and `buffered-end` when an earlier seek-back run coalesces into a retained EOF range. */
  bufferedEnd?: boolean
}

export type PlaybackController = {
  destroy: () => void
  /**
   * Get the data for a position in place BEFORE the playhead moves there.
   *
   * Resolves at once when that position already has data. The caller decides how long to wait,
   * because this can take as long as a read, which over a torrent has no ceiling.
   */
  prepareSeek: (time: number) => Promise<void>
  /** The element this pipeline drives, so a caller can read what actually got buffered. */
  videoElement: HTMLVideoElement
  selectSubtitleStream: (streamIndex: number | undefined) => void
  setExternalSubtitleTrack: (assContent: string) => void
  setExternalSupSubtitleTrack: (bytes: Uint8Array) => void
  clearExternalSubtitleTrack: () => void
  setSubtitleOffset: (offsetSeconds: number) => void
  setSubtitleRenderHeight: SubtitleRenderer['setMaxRenderHeight']
  setSubtitleDialogueFont: SubtitleRenderer['setDialogueFont']
  setSubtitleSimpleMode: SubtitleRenderer['setSimpleMode']
  /** The lines of the selected track sorted by start: all of an external one, of one in the file those read so far. */
  subtitleCues: () => readonly SubtitleCue[]
  /** Sizes the subtitles to the video's box again, after the video moved to a window whose page may be hidden. */
  relayoutSubtitles: () => void
  /** Keyframe index of the input, which is what maps a downloaded byte range onto the timeline. */
  indexes: MediaIndex[]
  /** Named spans the container declared, empty when it declared none. */
  chapters: MediaChapter[]
  /** Video frame rate reported by the container, or 0 when unknown. */
  fps: number
  /** What the file holds, as read to play it. */
  details: MediaDetails
  duration: number
  videoMimeType: string
  audioMimeType: string
}

/**
 * A terminal failure of the media element itself, as opposed to anything this pipeline did.
 *
 * It is worth its own type because it is the one error class that says something about the CURE:
 * the element is finished and no append will ever succeed against it again, so reporting it to the
 * viewer is pointless and only a rebuilt element clears it. The flag rather than an `instanceof`
 * is what survives the error crossing a module boundary.
 *
 * Start the same film on the same element again: what it fails at again and again is left out then.
 */
export class MediaElementError extends Error {
  readonly mediaElement = true
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'MediaElementError'
  }
}

export const isMediaElementError = (error: unknown): boolean =>
  !!error && typeof error === 'object' && (error as { mediaElement?: boolean }).mediaElement === true

// whether an element of this page has failed for want of a sound output
let unheard = false

type ManagedMediaSourceLike = MediaSource & { streaming?: boolean }
type BufferedChangeEvent = Event & { removedRanges?: TimeRanges }

const isManagedMediaSource = (source: MediaSource): source is ManagedMediaSourceLike => {
  if ('streaming' in source) return true
  const ctor = (globalThis as { ManagedMediaSource?: { prototype: object } }).ManagedMediaSource
  return typeof ctor === 'function' && source instanceof ctor
}

// ~20s behind the playhead stay, and 30s more than what is loaded ahead of it
const PRE_EVICT = -20
const POST_EVICT = 30
export const LOAD_AHEAD = 30
// Chrome and Firefox refuse more than about 150 MB of video that is still to be played, and a film has parts far above its mean
const MOST_BYTES_AHEAD = 100e6
// what stays on either side of the playhead after the browser refuses an append
const EVICT_TIGHT = 5
const MAX_APPEND_ATTEMPTS = 5
const SOURCE_OPEN_TIMEOUT = 15_000
// MSE fires SourceBuffer `error` ahead of the media thread's element `error` event.
const INIT_ERROR_SETTLE_MS = 500
// MediaSource can accept profiles the decoder rejects, including VP9 profiles 1 and 3 in Safari.
const isVideoCodecSupported = async (codec: string, video: FilmInit['videoInfo']) => {
  // H.264 in 10 bits, 4:2:2 or 4:4:4 passes both checks and fails to decode on iOS 26.5.
  if (isAppleWebKit() && /^avc[13]\.(6e|7a|f4)/i.test(codec)) return false
  // The usual 640 by 360 probe clears NVDEC's 144 by 144 HEVC minimum but exceeds AV1 level 2.0.
  // WebKit rejects that combination even when the actual 320 by 240 film plays.
  const av1 = codec.startsWith('av01.') ? video : undefined
  return decodingInfo(codec, av1?.width || 640, av1?.height || 360, av1?.fps || 24).then(info => info.supported !== false, () => true)
}
// WebKit's GPUProcess blocks its main thread across two CoreAudio HAL cycles (~160 to 190 ms) on
// AudioQueuePause/Stop when tearing down an active player. Assigning the next MediaSource queues an
// async CreateManager behind Destroy, while the first appendBuffer calls synchronous AddTrack; if
// AddTrack runs before CreateManager creates the renderer, GPUProcess terminates WebContent.
const WEBKIT_REBUILD_SETTLE_MS = 500
const WEBKIT_SOURCEOPEN_SETTLE_MS = 50
// Module-level because WebKit shares one GPUProcess main thread across every `<video>` in the process.
let lastElementResetAt = Number.NEGATIVE_INFINITY

const computeWebKitInitAppendDelay = (now: number, lastResetAt: number): number => {
  const elapsed = now - lastResetAt
  const remaining = Number.isFinite(lastResetAt) && elapsed >= 0 ? WEBKIT_REBUILD_SETTLE_MS - elapsed : 0
  return Math.max(remaining, WEBKIT_SOURCEOPEN_SETTLE_MS)
}

const waitForAppleWebKitRenderer = (
  videoElement: HTMLMediaElement,
  mediaSource: MediaSource,
  resetAt: number,
  isAborted: () => boolean,
): Promise<void> => {
  if (!isAppleWebKit()) return Promise.resolve()
  const delay = computeWebKitInitAppendDelay(performance.now(), resetAt)
  if (delay <= 0 || isAborted() || mediaSource.readyState !== 'open') return Promise.resolve()
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      videoElement.removeEventListener('error', done)
      mediaSource.removeEventListener('sourceclose', done)
      resolve()
    }
    const timer = setTimeout(done, delay)
    videoElement.addEventListener('error', done, { once: true })
    mediaSource.addEventListener('sourceclose', done, { once: true })
  })
}
/*
 * How far past the playhead a range may start and still count as the one holding it, which decides how
 * much to read and never whether to fetch.
 *
 * A range starts at its first presented frame. While libav-wasm moved every track by the reorder delay (before
 * 0.9.0), Firefox 151 reported each range 82 ms past its keyframe on most fixtures and 166 ms on anime-chapters, and
 * without the slack a playhead paused at 0 read the whole file and a prepared seek to a keyframe built no runway
 * (measured 2026-10-11). Firefox 157 and Chrome 155 now report the keyframe or earlier (measured 2026-10-30), and the
 * slack covers a file whose first picture comes after 0.
 */
const BOUNDARY_SLACK = 1
/*
 * Seconds of data a seek target needs behind it before the playhead is allowed to move there.
 *
 * Covering the target instant is not enough: the element plays through a one chunk island in well
 * under a second and runs dry, and that underrun drains firefox's decoder just as a seek into a hole
 * does. Measured in production, six seeks that all reported themselves prepared still wedged.
 */
const SEEK_RUNWAY = 3
// a failure after this long is not the last one again, though at the same place
const SAME_FAILURE_MS = 60_000
// how long the element may stand still with nothing left to wait for before that counts as a failure
const STUCK_MS = 10_000
// how much of a film may be missing at its end, in seconds, for it to end there as if it was whole
const LAST_MOMENTS = 15
// the longest a start waits for that much film. One that loads slower than it plays stops later whatever it starts with
const START_WAIT_MS = 10_000
// how long a read that failed is left before it is tried again
export const RETRY_AFTER_MS = 1_000
// the same for one that fails while the file is opened, which is tried again this often, or for so long at a busy server
const OPEN_RETRIES_MS = [250, 1_000, 2_000]
const OPEN_BUSY_MS = 60_000
// the fastest a drag may move the consumer's download window
const SEEK_REPORT_MS = 200
// a stretch of the film without a picture and without sound is a hole from this many seconds on
const HOLE = 2
// quiet time that ends a drag: pointermoves arrive every few ms, so this cannot cut one in half
const DRAG_SETTLE_MS = 250
// how far before a keyframe the lines are looked for that can still be on there. Few last longer
const LINE_SECONDS = 10
export const DEFAULT_BUFFER_SIZE = 2_500_000
// how often the film loads another piece
const PUMP_MS = 100
// how long each read of a film's fonts that failed is left before the next one
const FONT_RETRIES_MS = [1_000, 5_000, 15_000]

type Read = (offset: number, size: number) => Promise<ArrayBuffer>
/** Nothing in it once it is there says that it could not be read. */
type Piece = { offset: number, size: number, data?: Promise<ArrayBuffer | void>, there?: boolean }

// destroy() only terminates after a round trip into the wasm, so terminate on our own clock too
export const terminateRemuxer = (remuxer: { worker: Worker, destroy: () => Promise<void> }) => {
  const { worker } = remuxer
  const bail = setTimeout(() => worker.terminate(), 2_000)
  void remuxer
    .destroy()
    .catch(() => {})
    .finally(() => {
      clearTimeout(bail)
      worker.terminate()
    })
}

/**
 * The lines that begin between two times of a film, in seconds. After a jump they are those from before its keyframe: a
 * Matroska file has a line only where that begins, so one that is still on there is not read on the way.
 */
export type WantedLines = {
  from: number
  to: number
  /** Takes what was found, or undefined where it could not be read. Once the film has gone elsewhere it does nothing. */
  give: (lines?: SubtitleFragment[]) => void
}

type Start = { filling: () => boolean, loadTime: () => number, lines?: () => WantedLines | undefined, end?: () => void }
const latestStart = new WeakMap<HTMLMediaElement, Start>()

/**
 * Whether the film on an element is still loading ahead, from a source that has no time to spare for anyone else. Never
 * once it has what it wants or its browser takes, however little that is.
 */
export const isFilling = (videoElement: HTMLMediaElement) => latestStart.get(videoElement)?.filling() ?? false

/** How many seconds it takes to load a second of the film on an element, at the pace of its last reads. 0 until that is known. */
export const loadTimeOf = (videoElement: HTMLMediaElement) => latestStart.get(videoElement)?.loadTime() ?? 0

/** The lines that the film on an element lacks since its last jump, while it shows its subtitles and they can be on. */
export const wantedLinesOf = (videoElement: HTMLMediaElement) => latestStart.get(videoElement)?.lines?.()

/** Ends a start that has not given its controller yet, at once: the element may have another player by the time it would. */
export const cancelStart = (video: HTMLVideoElement) => {
  latestStart.get(video)?.end?.()
  latestStart.delete(video)
}

/**
 * Where an element failed last in the film of that length, which is a stretch when the browser rejected a piece, how
 * often in a row, and what is left out of the film since. An element that failed has to be started again, so this
 * outlives a start.
 */
type Damage = {
  length: number, from: number, to: number, when: number, count: number, spots: { from: number, to: number }[]
  /** Whether the player decodes it instead. False once its own decoder did not get over the start of it either. */
  software?: boolean
  /** Where the playhead was at the first failure of the row, before it went on behind what is left out. */
  began: number
  /** Whether the browser ever had a picture of it to show. */
  seen?: boolean
}
const damages = new WeakMap<HTMLVideoElement, Damage>()
/** The fonts of the film on an element, which has them at once when it starts anew, as with another sound track. */
const filmFonts = new WeakMap<HTMLVideoElement, { length: number, files: Attachment[] }>()
/** The formats that a browser said it can decode, and then showed nothing of a film in. */
const unseen = new Set<string>()

/** Opens a file and plays it on an element. A newer start on the same element wins: one still opening rejects with `Cancelled`. */
export const startPlayback = async (options: PlaybackOptions): Promise<PlaybackController> => {
  const {
    videoElement, subtitleContainer, read, length, publicPath, libavWorkerUrl,
    jassubWorkerUrl, jassubWasmUrl, jassubWasmWorkerUrl, jassubLegacyWasmUrl, jassubLegacyWasmWorkerUrl,
    defaultFontUrl, cjkFontUrl, bufferSize = DEFAULT_BUFFER_SIZE, loadAhead = () => LOAD_AHEAD,
    audioStreamIndex, chooseAudioStream, onReady, onError, onRecovered, onSeek, onSubtitleStreams,
    simpleMode, onSimpleCues, onEarlierLines, onAudioStreams, onOutput, bufferedEnd: reportBufferedEnd = false,
  } = options

  let destroyed = false
  // whether there was nothing to load when that was last looked at, or nothing that others would have to wait for
  let resting = false
  // whether a read ever failed
  let scarce = false
  // a source that gives a piece in less time than passes between two of them is idle for the rest, unless it counts them
  const start: Start = {
    filling: () => !destroyed && !videoElement.error && !resting && (opening || scarce || recentReads.some(({ ms }) => ms > PUMP_MS)),
    loadTime: () => loadTime(videoElement.duration),
  }
  latestStart.set(videoElement, start)
  const known = damages.get(videoElement)
  const damage: Damage = known?.length === length ? known : { length, from: -1, to: -1, when: 0, count: 0, spots: [], began: 0 }
  damages.set(videoElement, damage)
  const mode = options.videoDecode ?? 'auto'
  let software = mode === 'software' || !!damage.software
  const openedAt = performance.now()
  // the last few reads, which tell how fast the film loads
  const recentReads: { bytes: number, ms: number }[] = []
  /** How many seconds it takes to load a second of a film this long. */
  const loadTime = (duration: number) => {
    const bytes = recentReads.reduce((sum, read) => sum + read.bytes, 0)
    const ms = recentReads.reduce((sum, read) => sum + read.ms, 0)
    return bytes && duration > 0 ? length / duration * ms / bytes / 1000 : 0
  }
  let seekGeneration = 0
  // when a read failed since the last seek. libav loses what that read was for and never comes to the end of the file,
  // until a seek clears it
  let failedAt: number | undefined
  // what every read fails with by now, since when, and when the last one did
  let failing: { cause: unknown, from: number, to: number } | undefined
  // libav takes a file for unreadable at the first read that fails while it is opened
  let opening = true
  // whether the picture of an mp4 is encrypted, and how many of its sounds. libav hands out such a one as if it was none, and
  // a browser fails at it only after seconds, or shows noise
  let encrypted = false
  let encryptedSounds = 0
  const timedRead: Read = async (offset, size) => {
    const from = performance.now()
    const data = await read(offset, size)
    recentReads.push({ bytes: data.byteLength, ms: performance.now() - from })
    if (recentReads.length > 3) recentReads.shift()
    return data
  }
  // The piece behind the last one, for a film whose picture is drawn here: libav decodes none while it waits for a read. On a
  // line three times as fast as the film the picture stood for 14 s of 23 (2026-12-24).
  let ahead: Piece | undefined
  const fetchAhead = () => {
    const piece = ahead
    if (piece) piece.data ??= timedRead(piece.offset, piece.size).catch(() => {}).finally(() => { piece.there = true })
  }
  const readPiece: Read = async (offset, size) => {
    const generation = seekGeneration
    for (let attempt = 0; ; attempt++) {
      try {
        const loaded = ahead?.offset === offset && ahead.size === size ? await ahead.data : undefined
        const data = loaded ?? await timedRead(offset, size)
        if (opening) {
          const header = new TextDecoder('latin1').decode(data)
          encrypted ||= /stsd[^]{12}encv/.test(header)
          // it can be read several times
          encryptedSounds = Math.max(encryptedSounds, header.split(/stsd[^]{12}enca/).length - 1)
        }
        failing = undefined
        const next = offset + size
        // while it opens a file, libav looks at its end as well, and may go on from another place afterwards
        if (software && (next < length || !opening) && !destroyed && generation === seekGeneration) {
          ahead = next < length ? { offset: next, size } : undefined
          if (!opening) fetchAhead()
        }
        return data
      } catch (error) {
        scarce = true
        const now = performance.now()
        failing = { cause: error, from: failing?.from ?? now, to: now }
        const patient = isBusy(error) && now - openedAt < OPEN_BUSY_MS
        const wait = patient ? RETRY_AFTER_MS : OPEN_RETRIES_MS[attempt]
        if (wait === undefined || !opening || latestStart.get(videoElement) !== start) {
          if (generation === seekGeneration) failedAt = now
          throw error
        }
        await new Promise((resolve) => setTimeout(resolve, wait))
      }
    }
  }
  const make = async (streamIndex: number | undefined) => (await import('libav-wasm')).makeRemuxer({
    publicPath,
    workerUrl: libavWorkerUrl,
    video: software ? 'software' : 'passthrough',
    workerOptions: { type: 'module' },
    bufferSize,
    length,
    audioStreamIndex: streamIndex,
    lateAttachments: true,
    read: readPiece,
  })
  // a decoder that is gone for some seconds fails everywhere, and without a pause that would leave out minutes of a
  // sound film
  if (damage.count > 4) await new Promise((resolve) => setTimeout(resolve, damage.when + 1_000 - performance.now()))
  let remuxer = await make(audioStreamIndex).catch((error: unknown) => {
    // the previews and the loudness analysis wait for a film that is still being opened
    destroyed = true
    throw error
  })

  const teardown: (() => void)[] = []
  const runTeardown = () => {
    if (destroyed) return
    destroyed = true
    for (const step of [...teardown].reverse()) {
      try { step() } catch {}
    }
  }
  teardown.push(() => terminateRemuxer(remuxer))

  try {
    const init = () => remuxer.init() as Promise<FilmInit>
    // Probe the actual passthrough session. Supported files pay for one
    // worker and one header read. Never retry I/O or corrupt input as video.
    const fallback = async (index: number | undefined) => {
      terminateRemuxer(remuxer)
      software = true
      remuxer = await make(index)
      return init()
    }
    let metadata = await init().catch(error => {
      if (mode !== 'auto' || !String(error?.message ?? error).includes('No playable video track')) throw error
      return fallback(audioStreamIndex)
    })
    if (encrypted || encryptedSounds && encryptedSounds >= (metadata.audioStreams?.length ?? 0)) {
      throw labelledError('This browser cannot play the codecs in this file: {codecs}', { codecs: 'CENC' })
    }
    const byDefault = metadata.audioStreamIndex
    const chosen = audioStreamIndex ?? chooseAudioStream?.(metadata.audioStreams ?? [])
    if (audioStreamIndex === undefined && chosen !== undefined && chosen !== byDefault) {
      terminateRemuxer(remuxer)
      remuxer = await make(chosen)
      metadata = await init()
    }

    const videoCodec = metadata.info.output.videoMimeType
    const codecs = [videoCodec, metadata.info.output.audioMimeType].filter(Boolean).join(',')
    const videoMime = `video/mp4; codecs="${codecs}"`
    if (!software && (!videoCodec || !MediaSource.isTypeSupported(videoMime)
      || !MediaSource.isTypeSupported(`video/mp4; codecs="${videoCodec}"`)
      || !(await isVideoCodecSupported(videoCodec, metadata.videoInfo)))) {
      if (mode === 'passthrough') {
        if (!videoCodec) throw labelledError('The video codec in this file could not be identified')
        throw labelledError('This browser cannot play the codecs in this file: {codecs}', { codecs })
      }
      metadata = await fallback(chosen)
    }
    opening = false
    const turn = software || isAppleWebKit() ? metadata.videoInfo.rotation : 0
    const details = detailsOf(metadata, software)
    const silent = software && !metadata.hasAudio
    const audioCodec = silent ? 'mp4a.40.2' : metadata.info.output.audioMimeType
    const mime = software ? `audio/mp4; codecs="${audioCodec}"` : videoMime
    if (software && !MediaSource.isTypeSupported(mime)) {
      throw labelledError('This browser cannot play the codecs in this file: {codecs}', { codecs: audioCodec })
    }
    // libav can know a format and still not decode it, as AV1, for which it only has a graphics card's decoder. The first
    // picture tells
    let firstPicture = software ? remuxer.readVideo() : undefined
    // whether it is behind 300 damaged ones, at which libav gives up
    let late = false
    const began = await firstPicture?.then(({ frames }) => frames[0] && frames[0].ptsMs / 1000, async (error) => {
      if (failedAt !== undefined) return
      const codecs = metadata.videoInfo.codec.toUpperCase()
      if (!String(error).includes('Invalid data')) {
        throw labelledError('This browser cannot play the codecs in this file: {codecs}', { codecs }, { cause: error })
      }
      late = await remuxer.seek(metadata.info.input.duration / 2).then(() => remuxer.readVideo()).then(({ frames }) => frames.length > 0, () => false)
      if (!late) throw labelledError('Playback failed', undefined, { cause: error })
      firstPicture = undefined
    })
    const audioStreams = metadata.audioStreams ?? []
    const selectedAudio = audioStreams.some((s) => s.streamIndex === chosen) ? chosen! : byDefault

    // from here on it touches the element
    if (latestStart.get(videoElement) !== start) throw new Error('Cancelled')
    // a recording can begin a second or two before its first keyframe
    if (damage.software && !damage.seen && (late || began && began > damage.began + 2)) {
      // what the browser showed nothing of is damaged, so that goes on with it behind the damage
      damage.software = false
      if (began) damage.spots.push({ from: damage.began, to: began - 0.05 })
      runTeardown()
      return startPlayback(options)
    }
    start.end = runTeardown
    fetchAhead()
    fileTurns.set(videoElement, turn)
    const subtitles = createSubtitleRenderer({
      video: videoElement,
      container: subtitleContainer,
      workerUrl: jassubWorkerUrl,
      wasmUrl: jassubWasmUrl,
      wasmWorkerUrl: jassubWasmWorkerUrl,
      legacyWasmUrl: jassubLegacyWasmUrl,
      legacyWasmWorkerUrl: jassubLegacyWasmWorkerUrl,
      defaultFontUrl,
      cjkFontUrl,
      simpleMode,
      maxRenderHeight: options.maxRenderHeight,
      dialogueFont: options.dialogueFont,
      overrideFonts: options.overrideFonts,
      onStreams: onSubtitleStreams,
      onSimpleCues,
    })
    teardown.push(() => subtitles.destroy())
    // The fonts of a film can be more than its first minutes. They load for lines that are on, once the film leaves its source time for them
    let fontsMayLoad = false
    let fontTurn: (() => void) | undefined
    const readFont: Read = async (offset, size) => {
      for (let attempt = 0; ; attempt++) {
        if (!fontsMayLoad) await new Promise<void>((resolve) => { fontTurn = resolve })
        try {
          return await read(offset, size)
        } catch (error) {
          const wait = FONT_RETRIES_MS[attempt]
          if (wait === undefined) throw error
          await new Promise((resolve) => setTimeout(resolve, wait))
        }
      }
    }
    const loadFonts = async () => {
      const known = filmFonts.get(videoElement)
      const files = known?.length === length ? known.files : metadata.hasAttachments ? await remuxer.readAttachments(readFont) : []
      if (destroyed) return
      filmFonts.set(videoElement, { length, files })
      subtitles.pushAttachments(files)
    }
    loadFonts().catch((error) => { if (!destroyed) console.warn('the fonts of the film did not load', error) })

    let outstandingError = false
    // whether it is of pictures that could not be drawn, which no read of the sound takes back until the next seek
    let pictureFailed = false
    // 'Cancelled' covers both an aborted task and a read that gave up, so it is only noise mid-seek
    const reportError = (error: unknown, aborted: boolean, terminal = false) => {
      const cancelled = (error as Error)?.message === 'Cancelled'
      if (aborted && cancelled) return
      // an element that failed refuses everything from then on, and tells of its failure a moment later
      if (videoElement.error && !terminal) return
      console.error(error)
      // A terminal failure of the element outranks whatever was already outstanding. It is the one
      // error whose HANDLING differs, and the sequence that produces it starts with a starved
      // buffer, which is also when a read is most likely to have reported first. Swallowing it
      // behind that earlier report would leave the caller holding a dead element, able to fix it
      // and never told to.
      if (outstandingError && !terminal) return
      outstandingError = true
      onError?.(cancelled ? labelledError('Reading the video file failed', undefined, { cause: error }) : error)
    }

    /**
     * A terminal failure of the media element, attached before the MediaSource is bound so an error
     * during init append cannot pass unobserved and leave the interval stopped for good.
     */
    let elementFailed = false
    const recovered = () => {
      // what still arrives for an element that has failed does not repair it
      if (!outstandingError || pictureFailed || elementFailed) return
      outstandingError = false
      onRecovered?.()
    }

    // whether a keyframe of the film is followed by pictures from before it
    let open = false
    // the piece that the browser rejected, which it can long before the playhead gets there, and where that was then
    let rejected: { pts: number, duration: number, playhead: number } | undefined
    // whether it took one. WebKit 26.5 says of an element that failed that nothing is loaded
    let accepted = false
    /**
     * Leaves the piece that the element keeps failing at out of the film. The browser's decoder can fail on a sound
     * film as well, and a new one gets over that, but what fails again and again is damaged. Each failure right behind
     * doubles what is left out, so that a film without a sound part left comes to its end after some seconds.
     *
     * A film with open groups the player decodes itself then. On H.264 whose pictures can refer to two others or more the
     * decoders of Chrome 159, Firefox 153 and WebKit 26.5 fail after every jump into such a group (2026-12-24).
     */
    const noteFailure = () => {
      const time = videoElement.currentTime
      // When a damaged tail shortens the film, the clock can land exactly at the end
      // of the piece that failed. Include that piece in the retry's 50 ms tolerance.
      const from = rejected?.pts ?? (time === videoElement.duration ? Math.max(0, time - 0.05) : time)
      const to = from + (rejected?.duration ?? 0)
      const when = performance.now()
      // silence has taken the place of what was left out of a film drawn here, so nothing there is damaged
      const places = pictures ? [damage, ...damage.spots] : [damage]
      // Chrome decodes a second ahead, so it can fail behind what was left out while the playhead still stands before that
      const stayed = !rejected && Math.abs(time - damage.began) < 0.5
      const again = when - damage.when < SAME_FAILURE_MS && (stayed || places.some((place) => place.to > from - 0.5 && place.from < to + 0.5))
      const count = again ? damage.count + 1 : 1
      const more = count - (rejected ? 2 : 3)
      if (!again) damage.began = time
      // Shows nothing of the film, though some of it was left out. Chrome 160 on Linux says that it can decode HEVC with an
      // NVIDIA card, and cannot (2026-12-25). The next film in that format needs no more than one failure
      const format = videoCodec?.slice(0, 4) ?? ''
      const blind = (damage.spots.length > 0 || unseen.has(format)) && !!format && !damage.seen && damage.software === undefined
        && !/audio/i.test(videoElement.error?.message ?? '')
      if (mode === 'auto' && !software && (blind || count > 1 && open && format.startsWith('avc'))) {
        damage.software = true
        damage.spots = []
        if (blind) {
          unseen.add(format)
          videoElement.currentTime = damage.began
        }
      }
      // a decoder that does not even start says nothing of the film
      else if (more >= 0 && (rejected || accepted)) {
        damage.spots.push({ from, to: (again ? Math.max(from, damage.from) : from) + Math.max(0, 2 ** (more - 1) - 1) })
      }
      Object.assign(damage, { from, to, when, count })
      return more
    }

    /** Stops with the player's own message. The next start tries all of the film again. */
    const giveUp = (cause?: Error) => {
      damages.delete(videoElement)
      reportError(labelledError('Playback failed', undefined, { cause }), false, true)
    }

    /**
     * Whether the film did not end, though the element says so. When Chrome rejects a piece that it was waiting for it
     * sometimes goes to the end of the film, right before it says that it failed (151, 2026-12-23).
     */
    const endsFalsely = () => !!rejected && videoElement.ended
    const onFalseEnd = (event: Event) => { if (endsFalsely()) event.stopImmediatePropagation() }

    const onElementError = () => {
      if (elementFailed || destroyed) return
      elementFailed = true
      if (endsFalsely()) videoElement.currentTime = rejected!.playhead
      const error = videoElement.error
      const failure = new MediaElementError(`the media element failed: ${error?.message ?? 'unknown'}`, { cause: error })
      unheard ||= isUnheard(error)
      // a picture did not help, or it does not even start: by then more was left out than any film lasts
      if (isUnheard(error) ? black || !pictures : noteFailure() > 16) giveUp(failure)
      else reportError(failure, false, true)
    }

    let picturesRead = { pts: 0, offset: 0 }
    const readVideo: typeof remuxer.readVideo = async (limits) => {
      const read = firstPicture ?? remuxer.readVideo(limits)
      firstPicture = undefined
      const result = await read
      picturesRead = { pts: result.pts, offset: result.offset }
      return result
    }
    const pictures = software ? createSoftwareVideo(
      videoElement, subtitleContainer, metadata.videoInfo, { readVideo },
      () => { void pump().catch(error => reportError(error, destroyed)) },
      () => { void seekTo(videoElement.currentTime) },
      error => {
        if (readFailed()) return
        pictureFailed = true
        reportError(error, destroyed)
      },
    ) : undefined
    teardown.push(pictures ? () => pictures.destroy() : showHdrAsSdr(videoElement, metadata.videoInfo))
    onAudioStreams?.(audioStreams, selectedAudio)

    const mediaSource = new MediaSource()
    const managed = isManagedMediaSource(mediaSource)
    if (managed) {
      // iOS Safari opens ManagedMediaSource via object URL only once remote playback is disabled
      // (or a secondary AirPlay <source> is present); restore the caller's setting after load() reset.
      const hasProp = Reflect.has(videoElement, 'disableRemotePlayback')
      const priorProp = hasProp ? videoElement.disableRemotePlayback : undefined
      const priorAttr = videoElement.getAttribute('disableremoteplayback')
      if (hasProp) videoElement.disableRemotePlayback = true
      else videoElement.setAttribute('disableremoteplayback', '')
      teardown.push(() => {
        if (hasProp && priorProp !== undefined) videoElement.disableRemotePlayback = priorProp
        if (priorAttr !== null) videoElement.setAttribute('disableremoteplayback', priorAttr)
        else if (!hasProp) videoElement.removeAttribute('disableremoteplayback')
      })
    }
    if (videoElement.hasAttribute('src')) {
      lastElementResetAt = performance.now()
    }
    const resetAt = lastElementResetAt
    const mediaSourceUrl = URL.createObjectURL(mediaSource)
    teardown.push(() => URL.revokeObjectURL(mediaSourceUrl))
    // a new `src` puts the speed back to the default, over one the viewer chose while the file was being opened
    const { playbackRate } = videoElement
    videoElement.src = mediaSourceUrl
    videoElement.playbackRate = playbackRate
    /**
     * Give the element back, before the url it is holding is revoked.
     *
     * Revoking alone detaches nothing: `src` still names the dead MediaSource, the old SourceBuffer
     * is still attached to it, and the decoder keeps whatever state it was in. That matters because
     * this pipeline is REBUILT in place, on the same element, whenever the audio track changes, and
     * the rebuild awaits a wasm load plus a header read before it assigns a new `src`. On a torrent
     * that is seconds of the element sitting on a corpse.
     *
     * `load()` is the only thing that actually resets it: the media element load algorithm aborts
     * the current resource and clears the decoder. Without it the element goes from an ended source
     * straight into fresh appends with no seek in between, which is exactly the sequence that makes
     * firefox hand a real packet to a drained decoder (`avcodec_send_packet error: End of file`).
     * Pushed AFTER the revoke so the reversed teardown runs it FIRST.
     */
    teardown.push(() => {
      if (videoElement.getAttribute('src') === mediaSourceUrl) {
        // Prototype call so internal teardown does not look like an explicit viewer pause to wrapper hooks.
        try { HTMLMediaElement.prototype.pause.call(videoElement) } catch {}
        videoElement.removeAttribute('src')
        // no src and no <source> children means the load algorithm goes straight to NETWORK_EMPTY
        // without firing `error`, so this cannot manufacture the failure it exists to prevent
        videoElement.load()
        lastElementResetAt = performance.now()
        fileTurns.delete(videoElement)
      }
    })
    // Pushed AFTER the load() reset so reversed teardown detaches the error listener first.
    videoElement.addEventListener('error', onElementError)
    teardown.push(() => videoElement.removeEventListener('error', onElementError))
    videoElement.addEventListener('loadeddata', () => {
      if (software || destroyed) return
      damage.seen = true
      unseen.delete(videoCodec!.slice(0, 4))
    }, { once: true })
    for (const type of ['timeupdate', 'pause', 'ended']) {
      videoElement.addEventListener(type, onFalseEnd, true)
      teardown.push(() => videoElement.removeEventListener(type, onFalseEnd, true))
    }

    let black: ReturnType<typeof addBlackPicture> | undefined
    const sourceBuffer = await new Promise<SourceBuffer>((resolve, reject) => {
      const page = videoElement.ownerDocument
      let timeout: ReturnType<typeof setTimeout> | undefined
      // Chrome opens nothing in a hidden page that has played no film yet, until the page is shown
      const limit = () => {
        clearTimeout(timeout)
        if (page.visibilityState === 'hidden') return
        timeout = setTimeout(() => { cleanup(); reject(labelledError('The MediaSource never opened')) }, SOURCE_OPEN_TIMEOUT)
      }
      limit()
      page.addEventListener('visibilitychange', limit)
      const cleanup = () => {
        clearTimeout(timeout)
        page.removeEventListener('visibilitychange', limit)
        mediaSource.removeEventListener('sourceopen', onSourceOpen)
        mediaSource.removeEventListener('sourceclose', onFail)
        mediaSource.removeEventListener('error', onFail)
      }
      const onSourceOpen = () => {
        try {
          const sb = mediaSource.addSourceBuffer(mime)
          sb.mode = 'segments'
          sb.timestampOffset = silent ? 0 : metadata.timestampOffset
          if (pictures && unheard) {
            black = addBlackPicture(mediaSource)
            // too small to show beside the picture that is drawn over it
            const { objectFit } = videoElement.style
            videoElement.style.objectFit = 'none'
            teardown.push(() => { videoElement.style.objectFit = objectFit })
          }
          const duration = metadata.info.input.duration
          if (Number.isFinite(duration) && duration > 0) mediaSource.duration = duration
          cleanup()
          resolve(sb)
        } catch (error) {
          cleanup()
          reject(error)
        }
      }
      const onFail = () => { cleanup(); reject(labelledError('The MediaSource closed before a SourceBuffer could be created')) }
      mediaSource.addEventListener('sourceopen', onSourceOpen, { once: true })
      mediaSource.addEventListener('sourceclose', onFail, { once: true })
      mediaSource.addEventListener('error', onFail, { once: true })
      // one that has yet to open closes without a word
      teardown.push(onFail)
    })

    await waitForAppleWebKitRenderer(
      videoElement,
      mediaSource,
      resetAt,
      () => elementFailed || destroyed || !!videoElement.error,
    )
    if (!elementFailed && !videoElement.error && !destroyed && mediaSource.readyState !== 'open') {
      throw labelledError('The MediaSource closed before a SourceBuffer could be created')
    }

    const { appendBuffer, unbufferRange, endOfStream, setDuration, newRun, appendBehind } = updateSourceBuffer(sourceBuffer, mediaSource)
    if (!elementFailed && !videoElement.error && !destroyed) {
      try {
        await Promise.all([appendBuffer(silent ? silentInit() : metadata.data), black?.start()])
      } catch (error) {
        // MSE fires SourceBuffer `error` before the media thread delivers the element `error` event,
        // so wait briefly for it before deciding this was a plain append failure.
        if (!elementFailed && !videoElement.error) {
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer)
              videoElement.removeEventListener('error', done)
              resolve()
            }
            const timer = setTimeout(done, INIT_ERROR_SETTLE_MS)
            videoElement.addEventListener('error', done, { once: true })
          })
        }
        if (!elementFailed && !videoElement.error) throw error
      }
    }
    if (videoElement.error) onElementError()

    let reading = false
    let seeking = false
    let dragTimer: ReturnType<typeof setTimeout> | undefined
    // how many prepares are in flight, so eviction knows not to delete what they are fetching
    let preparing = 0
    /*
     * Where buffering should aim while a seek is being prepared.
     *
     * The playhead has not moved there yet, so anything anchored on `currentTime` is aiming at the
     * position being left behind. `needsData` in particular would answer for the old position and
     * stop reading, which is how a prepare came to leave a one chunk island: enough to cover the
     * target instant, and nowhere near enough to play from.
     */
    let prepareTarget: number | undefined
    // where the playhead is about to go over a hole, which any other jump takes back
    let crossing: number | undefined
    const bufferAnchor = () => crossing ?? prepareTarget ?? videoElement.currentTime
    let finished = false
    // whether the end of the file was ever appended, which unlike `finished` a seek does not clear
    let endAppended = false
    // libav aborts the running task when a new one starts, so both flags need a generation token
    let readGeneration = 0
    type Fragment = { data: ArrayBuffer, pts: number, duration: number, silent?: boolean }
    let pending: Fragment | null = null
    let pendingAttempts = 0
    let lastAppendedEnd = 0
    let pendingBufferedEnd: BufferedRange | undefined
    let stoppedAtBufferedEnd = false
    // where the remuxer was last positioned, which is the floor of what it can still read forward from
    let lastSeekPosition = 0
    // in the first picture that a trimmed film shows. Its hidden ones last an instant each before that
    let firstSeen = 0
    // whether nothing was removed since, so everything read forward from there is still buffered
    let positioned = true
    let evicting = 0
    let reanchorOnPump = late
    let activePrepare: { time: number, generation: number, promise: Promise<void> } | undefined
    // Where the playhead sat when a quota refusal could not free anything inside the kept window, so
    // pump() waits for playback to move, cross a keyframe, or stall for 1 s instead of spinning while paused.
    let quotaAnchor: { time: number, keyframe: number, at: number } | undefined

    /** The last keyframe known at or before `time`. A film without an index names none, so its start stands for them all. */
    const activeKeyframe = (time: number) =>
      (metadata.indexes ?? []).reduce((last, { timestamp }) => timestamp <= time ? Math.max(last, timestamp) : last, 0)

    const bufferedSpan = () => getTimeRanges(sourceBuffer).reduce((sum, { start, end }) => sum + end - start, 0)

    const remove = async (start: number, end: number) => {
      positioned = false
      if (pendingBufferedEnd && start < pendingBufferedEnd.to && end > pendingBufferedEnd.from - 0.1) pendingBufferedEnd = undefined
      evicting++
      try { await unbufferRange(start, end) } finally { evicting-- }
    }

    /**
     * Removes what is behind the playhead and far ahead of it, and says whether anything went. Never a part of the run
     * being played: the reader is past it already, and does not come back for it. Behind the playhead that run begins at a
     * keyframe, and a film may have one in minutes, or none that is known. Then all of it stays until the browser makes room
     * by itself.
     *
     * `refused` is a piece the browser had no room for. Then only what lies beyond that piece goes, since the reader gets to
     * it again. At the end of the run being played that is nothing: cutting such a run 20 s ahead of the playhead loaded
     * the same ten seconds of a 40 Mb/s film again and again in Chrome and Firefox, 3.7 times the film in all (measured
     * 2026-12-22). But after a short step back the piece belongs before the run, and Firefox drops none of it by itself.
     */
    const evict = async (refused?: Fragment): Promise<boolean> => {
      /*
       * Hold off while a seek is prepared. Eviction is anchored on the playhead, and `prepareSeek` deliberately appends far
       * from it, so running now deletes exactly what was just fetched. Unless an append was refused, also hold off while a
       * prior eviction or a remuxer seek is in flight: the 100ms interval below stacked duplicate removes onto the
       * SourceBuffer queue whenever a remove or append took over 100ms.
       */
      const held = () => preparing > 0 || (!refused && (seeking || videoElement.seeking || dragTimer !== undefined))
      if (held() || (!refused && evicting > 0)) return false
      const before = bufferedSpan()
      const ct = videoElement.currentTime
      const pre = refused ? -EVICT_TIGHT : PRE_EVICT
      const backEnd = Math.min(ct + pre, activeKeyframe(ct) - 0.1)
      // From 0, never from the reported start: once a group is removed, Firefox 151 reports the start
      // 1 ms after the keyframe it still holds, so a remove from there keeps that frame for good
      // (measured 2026-10-11).
      if ((getTimeRanges(sourceBuffer)[0]?.start ?? Infinity) < backEnd) await remove(0, backEnd)
      if (!destroyed && !held()) {
        const time = videoElement.currentTime
        const farStart = refused
          ? Math.max(time + EVICT_TIGHT, refused.pts + refused.duration)
          : Math.max(time + secondsAhead() + POST_EVICT, playheadRange()?.end ?? 0)
        const farEnd = getTimeRanges(sourceBuffer).at(-1)?.end ?? 0
        if (farEnd > farStart) await remove(farStart, farEnd)
      }
      return !destroyed && bufferedSpan() < before - 0.05
    }

    /** How far to load ahead now. The bytes of a film without a length cannot be told. */
    const secondsAhead = () => Math.min(loadAhead(), Math.max(LOAD_AHEAD, MOST_BYTES_AHEAD * metadata.info.input.duration / length))

    // The slack covers a first segment that starts just after zero from audio priming.
    const needsData = () => {
      const ranges = getTimeRanges(sourceBuffer)
      if (!ranges.length) return true
      const ct = bufferAnchor()
      const range = ranges.find((r) => r.start <= ct + BOUNDARY_SLACK && ct < r.end)
      // A range holding the playhead that runs to an end still buffered leaves nothing to read: after a seek back,
      // reading on only appended again what was buffered, 13 reads of 32 KB on a move to 2 s before the end. From a
      // hole under the slack before that range nothing read the hole, and playback stopped there for good with
      // keyframes 0.833 s apart (measured 2026-10-12)
      if (endInBuffer() && atEnd(ct) && (!range || range.start <= ct)) return false
      /*
       * Measured on the run holding the anchor rather than across every island.
       *
       * Taking the max end over ALL ranges meant one stale island far ahead could refuse a read
       * right where the playhead was about to be. Repeated seeking is exactly how those islands
       * appear, and eviction is suppressed while a seek is being prepared, so they survive to do it.
       * Seen in production as forward seeks getting a 4s runway while every BACKWARD seek collapsed
       * to 1.0s, then 0.5s, then 0.3s, and wedged.
       */
      // a run that starts after the playhead leaves a hole to read first, however much it holds itself
      if (range && range.start > Math.max(ct + 0.05, BOUNDARY_SLACK)) return true
      // `buffered` holds all the time that a picture lasts, but Firefox 153, and Chromium 151 with VP9 on Linux, stand before that until
      // they have the next one
      const end = range && (stretched.length ? Math.min(range.end, filled) : range.end)
      return end === undefined || end < ct + secondsAhead()
    }

    const rangeAt = (time: number) =>
      getTimeRanges(sourceBuffer).find((r) => r.start <= time + BOUNDARY_SLACK && time < r.end)
    const playheadRange = () => rangeAt(videoElement.currentTime)

    // whether a position is at the furthest append, or the range holding it runs to it; the end may only
    // be signalled then. Past the shorter track's end no range holds the playhead while the MediaSource is
    // open, so a range alone never re-armed the end of a file whose tracks end 1 s apart (measured 2026-10-11)
    const atEnd = (time = videoElement.currentTime) => {
      const range = rangeAt(time)
      return time >= lastAppendedEnd - 0.1 || (!!range && range.end >= lastAppendedEnd - 0.1)
    }
    const trackAppendedEnd = () => {
      const ends = getTimeRanges(sourceBuffer).map((r) => r.end)
      if (ends.length) lastAppendedEnd = Math.max(lastAppendedEnd, ...ends)
      if (finished && lostFrom === undefined) endAppended = true
    }
    /*
     * Whether the end of the file is in the buffer. A seek clears `finished`, so past one it is read back
     * from `buffered`, since evict() and the browser both remove data: counted from a flag alone, a move to
     * the end of a file whose end had been removed signalled the end there, endOfStream cut the duration to
     * what was buffered, and the playhead went back to 20 s of 30 in both engines (measured 2026-10-12).
     */
    const reachesEnd = (end?: number) =>
      endAppended && (end ?? getTimeRanges(sourceBuffer).at(-1)?.end ?? 0) >= lastAppendedEnd - 0.1
    const endInBuffer = () => finished || reachesEnd()

    const retainedBufferedEnd = (ranges: ReturnType<typeof getTimeRanges>, from: number): BufferedRange | undefined => {
      if (!reportBufferedEnd || software || silent || !endAppended || !ranges.length) return undefined
      const tail = ranges.at(-1)!
      return tail.end >= lastAppendedEnd - 0.1 && from < tail.start ? { from: tail.start, to: tail.end } : undefined
    }

    const maybeEmitBufferedEnd = (
      before: ReturnType<typeof getTimeRanges>,
      chunkStart: number,
      chunkEnd: number,
      generation: number,
    ) => {
      const target = pendingBufferedEnd
      if (!target || finished || stoppedAtBufferedEnd || destroyed || generation !== seekGeneration) return
      const beforeTail = before.at(-1)
      if (!endInBuffer() || !beforeTail || Math.abs(beforeTail.start - target.from) > 0.1 || beforeTail.end < target.to - 0.1) {
        pendingBufferedEnd = undefined
        return
      }
      const afterTail = getTimeRanges(sourceBuffer).at(-1)
      if (!afterTail || afterTail.end < target.to - 0.1) {
        pendingBufferedEnd = undefined
        return
      }
      const joined = afterTail.start < beforeTail.start - 0.01 &&
        afterTail.start <= chunkEnd + 0.1 &&
        chunkEnd >= target.from - 1.5
      if (!joined || needsData()) return
      pendingBufferedEnd = undefined
      stoppedAtBufferedEnd = true
      onOutput?.({ type: 'buffered-end', from: target.from, to: target.to })
    }

    /**
     * Tells the viewer that reads fail, once a second try did too, and only while the film stands still for them: it plays
     * on from what has loaded. A seek that works takes nothing back by itself, since libav can still have that piece.
     */
    const tellOfReads = () => {
      if (destroyed) return
      const range = playheadRange()
      // the sound of a film whose picture is drawn here plays on without that
      const stands = !!pictures || !range || stopsBefore(range.end)
      if (!failing || !stands) recovered()
      else if (!outstandingError && failing.to - failing.from >= RETRY_AFTER_MS) {
        reportError(labelledError('Reading the video file failed', undefined, { cause: failing.cause }), false)
      }
    }
    /**
     * Whether a read failed since the last seek. Then nothing it led to is used, and a pump after `RETRY_AFTER_MS` reads it
     * again, which is a seek.
     */
    const readFailed = () => {
      if (failedAt === undefined) return false
      positioned = false
      reanchorOnPump = true
      tellOfReads()
      return true
    }

    // whether the file was read to its end since the last seek, and how far that run fills the buffer, silence included
    let readDone = false
    let filled = 0
    // FFmpeg may report AV_NOPTS_VALUE as a large negative duration
    const namedEnd = metadata.videoInfo.duration > 0 ? metadata.videoInfo.duration : Infinity
    /** Whether the film ends with the sound that ends at `time`. A picture drawn here can go on after it. */
    const overAt = (time: number) => !pictures || namedEnd - time < 0.1
    /** Whether half a second is loaded from the playhead on. The element stands before what only begins behind it. */
    const inHand = () => getTimeRanges(sourceBuffer).some(({ start, end }) => start <= bufferAnchor() + 0.05 && end >= bufferAnchor() + 0.5)
    /**
     * Whether no sound comes for a picture drawn here: the file has none, or none left, or its reader found none in all
     * it may hold back for the pictures, and those are not late. That is 1.6 s of a 1080p ProRes film, whose sound comes
     * with the next pictures, so what is in hand is used up first: WebKit 26.5 stops its clock for 0.1 to 0.2 s where
     * sound replaces silence (2026-12-25).
     */
    const soundless = () => !!pictures && (silent || readDone
      || (pictures.audioBlocked && !pictures.ended && pictures.horizon > bufferAnchor() && !inHand()))

    /**
     * The stretches with neither a picture nor sound: where each one ends, and where it begins. A recording has one
     * where two parts were joined whose clock jumps ahead. `buffered` does not show it, since libav lets a packet of
     * each track last as long as the jump.
     */
    const holes = new Map<number, number>()
    // the tracks of the last piece that have such a packet
    let stretched: number[] = []
    const noteHole = ({ data, pts }: Fragment) => {
      const tracks = new Set([...stretched, ...longSamples(data).map(({ track }) => track)])
      if (pictures || tracks.size < 2) return
      decodeBehindHole(data)
      // a jump into a hole finds it later than it begins
      if (pts - filled > HOLE) addHole(holes, filled, pts)
    }
    /** Whether a piece lies behind a hole that the playhead has yet to cross. Chrome plays the sound of such a piece at once. */
    const behindHole = ({ pts }: Fragment) =>
      [...holes.keys()].some((end) => pts > end - 0.25 && bufferAnchor() < end - 0.25)
    /** Where a piece ends, without a packet that lasts into a hole. */
    const endOf = ({ data, pts, duration }: Fragment) => {
      const long = longSamples(data)
      stretched = long.map(({ track }) => track)
      const longest = Math.max(0, ...long.map(({ share }) => share * duration))
      return pts + duration - (longest > HOLE ? longest : 0)
    }

    // where the last pieces begin that cannot be shown, until something behind them can
    let lostFrom: number | undefined
    /** Makes one hole of a piece that cannot be shown and those right before it. */
    const lose = ({ pts, duration }: Fragment) => {
      const end = Math.max(filled, pts + duration)
      lostFrom ??= pts
      addHole(holes, lostFrom, end)
      if (crossing === filled) crossing = end
      filled = end
      starting = false
    }
    // where the reader goes on instead of behind the last piece, how far it skipped so far, and the long pieces that it
    // read again
    let skipTo: number | undefined
    let skipped = 0
    const parted = new Set<number>()
    /** Whether a piece is not to be shown, since it is one that the element failed at. Its place is a hole then, or silence fills it. */
    const leaveOut = (piece: Fragment) => {
      const { pts } = piece
      // After damage the sound alone can look like a playable range. Leave out pictures
      // that still depend on a missing frame until the next keyframe.
      if (!pictures && lostFrom !== undefined && pts > lostFrom && groupOf(piece.data) === 'continuation') {
        lose(piece)
        return true
      }
      // the sound of the last piece can go on behind it
      const end = readDone ? Infinity : pts + piece.duration
      // right after a seek a piece is a second long, else it is all from a keyframe to the next, most of which can be sound
      const damaged = damage.spots.concat(damage.to > damage.from ? damage : [])
      if (!pictures && piece.duration > 1.5 && !parted.has(pts) && damaged.some(({ from, to }) => from < end - 0.05 && to > pts - 0.05)) {
        parted.add(pts)
        skipTo = pts
        finished = starting = false
        return true
      }
      // two pieces that touch may share some of their time, which is rounded
      const spots = damage.spots.filter(({ from, to }) => Math.min(end, to + 0.05) - Math.max(pts, from) > 0.005)
      if (!spots.length) return false
      const to = Math.max(end, Math.min(namedEnd, Math.max(...spots.map((spot) => spot.to))))
      // what fails right behind the spot that failed last is the same damage. Others are left out too, far ahead of the
      // playhead
      if (pts < damage.from + 0.5 && to > damage.from) damage.from = damage.to = to
      if (pictures) {
        finished = false
        return true
      }
      // a long spot is not read, for that could be most of the film. Once, since the last keyframe before its end can
      // be the one of this piece
      if (to > end && to > skipped) skipTo = skipped = to
      lose(piece)
      return true
    }

    const matroska = metadata.info.input.formatName.includes('matroska')
    // the keyframes with nothing missing from before them, where the reader came by or it was read since
    const complete = new Set<number>()
    let missing: WantedLines | undefined
    teardown.push(() => { missing = undefined })
    const wantedLines = () => {
      const shown = (subtitles.getSelectedStream() ?? SUBTITLES_OFF) !== SUBTITLES_OFF
      return shown && missing && videoElement.currentTime < missing.to + LINE_SECONDS ? missing : undefined
    }
    start.lines = wantedLines
    /** Asks for the lines from before a keyframe that the reader begins at. */
    const wantLines = (keyframe: number) => {
      if (!matroska || keyframe <= 0 || complete.has(keyframe)) return
      const wanted: WantedLines = {
        from: Math.max(0, keyframe - LINE_SECONDS),
        to: keyframe,
        give: (lines) => {
          if (wantedLines() !== wanted) return
          missing = undefined
          if (!lines) return
          complete.add(keyframe)
          subtitles.pushFragments(lines)
          onEarlierLines?.()
        },
      }
      missing = wanted
    }

    let preparedVideoTime: number | undefined
    const seekTo = async (time: number) => {
      missing = undefined
      crossing = undefined
      pictures?.invalidate()
      pictureFailed = false
      finished = false
      readDone = false
      filled = time
      stretched = []
      lostFrom = skipTo = undefined
      skipped = 0
      parted.clear()
      reanchorOnPump = false
      failedAt = undefined
      pendingBufferedEnd = undefined
      stoppedAtBufferedEnd = false
      seeking = true
      resting = false
      pending = null
      pendingAttempts = 0
      quotaAnchor = undefined
      lastSeekPosition = time
      positioned = true
      const generation = ++seekGeneration
      try {
        // `seek` ends by reading, and that read can hit the end of the file, which finalizes the
        // muxer: libav writes the mp4 trailer and cannot be read from again. Dropping the flag left
        // this side believing the stream was still open, so the next pump read straight back into a
        // context that had already been torn down.
        const { data, pts, duration, subtitles: fragments, finished: done, generation: id, backpressure } = await remuxer.seek(time)
        if (destroyed || generation !== seekGeneration) return
        // what libav says of a read that gave up, when it says anything
        if (readFailed()) throw new Error('Cancelled')
        pictures?.start(id, backpressure, preparedVideoTime === time ? time : undefined)
        // the sound alone begins at the place itself
        wantLines(pictures ? activeKeyframe(time) : pts)
        if (silent) return
        readDone = done
        if (done && overAt(pts + duration)) finished = true
        if (fragments?.length) subtitles.pushFragments(fragments)
        const bufferedTail = !done ? retainedBufferedEnd(getTimeRanges(sourceBuffer), pts) : undefined
        pendingBufferedEnd = bufferedTail
        onOutput?.(bufferedTail
          ? { type: 'run', pts: metadata.timestampOffset, from: pts, bufferedEnd: bufferedTail }
          : { type: 'run', pts: metadata.timestampOffset, from: pts })
        if (data.byteLength) onOutput?.({ type: 'fragment', data })
        if (done) onOutput?.({ type: 'end' })
        if (data.byteLength) {
          const piece = { data, pts, duration }
          if (!leaveOut(piece)) pending = piece
          fresh = true
          if (!gathering()) await flushPending()
        }
        if (generation === seekGeneration) tellOfReads()
      } catch (error) {
        const current = generation === seekGeneration
        if (current) positioned = false
        if (!current || !readFailed()) reportError(error, destroyed || !current)
      } finally {
        if (generation === seekGeneration) seeking = false
      }
    }

    /**
     * How much film a start waits for, in seconds: what plays while the next second of it loads, at the pace of the last
     * reads. The decoder hands the start over a second at a time, and a film that began on its first second stopped after
     * it: up to three times in 12 s, for 2 to 10 s in all, over a line up to twice as fast as the film (2026-12-22).
     */
    const startRunway = () => {
      const next = loadTime(metadata.info.input.duration)
      return next && Math.max(...recentReads.map((read) => read.ms)) / 1000 + next
    }
    // a rejection does not tell which of several joined pieces is damaged
    let starting = damage.to <= damage.from
    const keepGroups = groupKeeper()
    // whether the next piece begins a run: it does not go on where the last one ended that the browser was given
    let fresh = false
    /** The loaded range that a piece goes over once more. It goes in as one with the rest of its group then, or all up to the end of the range. */
    const loadedUnder = ({ pts, duration }: Fragment) => pictures ? undefined
      : getTimeRanges(sourceBuffer).find((r) => r.start < pts + duration - 0.25 && pts < r.end - 0.5)
    /**
     * Whether the group at the playhead is replaced by a piece. WebKit then shows any other picture, for good while paused (26.5 and 27.2), and
     * Chromium 159 stands on the last one that it had until the next group (2026-12-25), unless the element begins anew.
     */
    const replacesPicture = (piece: Fragment) => {
      const time = videoElement.currentTime
      // a film may name no keyframes, and few have a group longer than 20 s
      const group = Math.max(activeKeyframe(time), time + PRE_EVICT)
      // the playhead can have come to the end of what is loaded meanwhile, where the reader goes on as a rule
      return piece.pts <= time && piece.pts + piece.duration > group && time < (loadedUnder(piece)?.end ?? -1) + 0.5
    }
    /**
     * Whether a jump began with only these ranges loaded and leads right behind one. WebKit takes the 1/8 s there for loaded, and then
     * never ends the jump, also once the next piece is in (26.5 and 27.2, 2026-12-26). It does when the element begins anew.
     */
    const beganEarly = (loaded: { end: number }[]) => isAppleWebKit() && videoElement.seeking
      && loaded.some(({ end }) => end <= videoElement.currentTime && videoElement.currentTime < end + 0.13)
    /** Whether the piece that was read waits for the next ones, to go in as one with them. */
    const gathering = () => {
      if (!pending || finished || pictures) return false
      const end = pending.pts + pending.duration
      const loaded = loadedUnder(pending)
      // one track can end a little before the piece does, and what a browser takes at once has a limit
      if (loaded) return end - 0.5 < loaded.end && pending.data.byteLength < MOST_BYTES_AHEAD / 2 && !keepGroups(pending.data)
      // the film is about to play by itself with too little of it read. A paused one shows its picture at once
      return starting && (videoElement.autoplay || !videoElement.paused) && performance.now() - openedAt < START_WAIT_MS
        && end - bufferAnchor() < startRunway()
    }
    const gathered = async () => {
      while (!destroyed && gathering()) await new Promise((resolve) => setTimeout(resolve, 100))
    }
    const joined = (first: Fragment, next: Fragment): Fragment => {
      const data = new Uint8Array(first.data.byteLength + next.data.byteLength)
      data.set(new Uint8Array(first.data))
      data.set(new Uint8Array(next.data), first.data.byteLength)
      return { data: data.buffer, pts: first.pts, duration: next.pts + next.duration - first.pts }
    }

    /**
     * Gives a film that names no length, as a recording cut off by a crash, the one its size and this place in it make
     * likely. The end of the film then sets the exact one.
     */
    const guessDuration = (time: number, offset: number) => {
      if (metadata.info.input.duration > 0 || endAppended || !(time > 0 && offset > 0)) return
      const seconds = time * length / offset
      if (Math.abs(seconds / mediaSource.duration - 1) > 0.05) void setDuration(seconds)
    }

    const silence = (from: number, to: number): Fragment | undefined => {
      const { timestampOffset } = sourceBuffer
      const fragment = silentFragment(from - timestampOffset, to - timestampOffset)
      return fragment && { ...fragment, pts: from, silent: true }
    }
    // silence is of a type of its own, which the source buffer is told whenever it takes turns with the film's sound
    let takesSilence = silent
    const appendFragment = ({ data, pts, duration, silent: next = false }: Fragment, behind = false) => {
      const changed = next !== takesSilence && appendBuffer(next ? silentInit() : metadata.data, next ? silentMime : mime)
      takesSilence = next
      // the keyframe can lie a millisecond before `pts`, by rounding or where its group was moved, and no picture lasts less than four
      return Promise.all([changed, behind ? appendBehind(data, pts - 0.004) : appendBuffer(data), black?.cover(Math.min(filled, pts), pts + duration)])
    }

    const flushPending = async () => {
      const segment = pending
      if (!segment) return
      const generation = seekGeneration
      const playhead = videoElement.currentTime
      const append = async () => {
        const before = getTimeRanges(sourceBuffer)
        // Firefox never ends a film whose last sound it gets a second time
        const ends = pictures && endAppended && endBufferedInSource() && before.at(-1)!.start < segment.pts + 0.01
        const under = keepGroups(segment.data) === 'whole' ? loadedUnder(segment) : undefined
        // the film would stop for a moment where the playhead is in there, 0.1 s in Firefox 153 and 0.6 s in WebKit 26.5. Not at the seam with what
        // was loaded right before it, for the sound of a piece begins a little before its pictures
        const has = ends || (!!under && under.start < segment.pts + 0.05 && segment.pts + segment.duration <= under.end
          && !before.some(({ end }) => end < under.start && end > under.start - 1))
        if (fresh && !(has && !pictures)) newRun().catch(() => {})
        // the clock needs sound from where it stands, and the film's can begin later than its picture
        while (pictures && segment.pts - filled > 0.05) {
          // a hole of the picture too is crossed, not waited out
          if (segment.pts - filled > HOLE && filled > bufferAnchor() + 1) return
          const start = silence(filled, segment.pts)!
          await appendFragment(start)
          if (pending !== segment) return
          filled += start.duration
        }
        const group = groupOf(segment.data)
        open ||= group === 'open'
        const anew = !has && replacesPicture(segment)
        if (!has) {
          await appendFragment(segment, fresh && !pictures && group === 'closed' && isChromiumEngine()
            && before.some(({ start, end }) => start < segment.pts - 0.1 && end > segment.pts - 0.5))
        }
        if (pending === segment) fresh = has
        if ((anew || beganEarly(before)) && pending === segment && playheadRange()) videoElement.currentTime = lastSeekPosition = videoElement.currentTime
        if (!pictures && segment.pts < 0.05 && videoElement.currentTime < segment.pts) {
          // in whole milliseconds, for Chrome rounds down to a microsecond, and that is before it
          firstSeen = Math.ceil(segment.pts * 1000 + 1) / 1000
          // one that plays is past those before it at once, and WebKit stood there for good in half of all starts (26.5, 2026-12-26)
          if (videoElement.paused && !videoElement.autoplay) videoElement.currentTime = lastSeekPosition = firstSeen
        }
        const end = segment.pts + segment.duration
        let reached = segment.silent ? end : endOf(segment)
        // the pictures drawn here may go on in there, with silence
        if (pictures && reached < end) {
          await unbufferRange(reached - 0.001, end)
          // Safari 18.4 takes the last half second before it out as well
          reached = Math.min(reached, rangeAt(segment.pts)?.end ?? segment.pts)
        }
        starting = false
        rejected = undefined
        accepted = true
        if (lostFrom !== undefined && segment.pts > lostFrom) {
          // a browser drops what it knows no keyframe for without a word
          if (getTimeRanges(sourceBuffer).some((range) => range.end > segment.pts + 0.005)) lostFrom = undefined
          else lose(segment)
        }
        trackAppendedEnd()
        // Safari tells nobody that more of a film has loaded (WebKit 26.5)
        if (isAppleWebKit()) videoElement.dispatchEvent(new Event('progress'))
        quotaAnchor = undefined
        if (pending === segment) {
          pending = null
          pendingAttempts = 0
          filled = Math.max(filled, reached)
        }
        maybeEmitBufferedEnd(before, segment.pts, segment.pts + segment.duration, generation)
      }
      // Chrome and Firefox refuse appends past about 150 MB of video that is still to be played
      const refused = (error: unknown) => (error as DOMException)?.name === 'QuotaExceededError'
      try {
        await append().catch(async (error) => {
          const freed = refused(error) && pending === segment && await evict(segment).catch(() => false)
          if (!freed || pending !== segment) throw error
          await append()
        })
      } catch (error) {
        if (pending !== segment) return
        if (refused(error) && playheadRange()) {
          const ct = videoElement.currentTime
          quotaAnchor = { time: ct, keyframe: activeKeyframe(ct), at: Date.now() }
          return
        }
        // what appendBuffer() throws says nothing of the piece
        if (!(error instanceof DOMException)) rejected = { pts: segment.pts, duration: segment.duration, playhead }
        pendingAttempts += 1
        if (pendingAttempts < MAX_APPEND_ATTEMPTS) return
        pending = null
        positioned = false
        throw error
      }
    }

    /** Reads or appends one piece, and returns the time it ends at if another can follow at once. */
    const pumpOnce = async (): Promise<number | undefined> => {
      // a settling drag is about to reposition the remuxer, so reading forward from where it
      // happens to sit is throwing a read away
      if (reading || seeking || dragTimer !== undefined || destroyed) return
      resting = true
      if (managed && mediaSource.streaming === false && preparing === 0 && !pictures?.needsAudio) return
      // the picture drawn here has no more than a few frames in hand, however much sound there is
      if ((reanchorOnPump || stoppedAtBufferedEnd) && (needsData() || (pictures && failedAt !== undefined))) {
        resting = false
        if (failedAt !== undefined && performance.now() - failedAt < RETRY_AFTER_MS) return
        reanchorOnPump = false
        stoppedAtBufferedEnd = false
        pending = null
        pendingAttempts = 0
        await seekTo(pictures ? bufferAnchor() : playheadRange()?.end ?? bufferAnchor())
        if (!positioned && !destroyed && !elementFailed) reanchorOnPump = true
        return
      }
      if (quotaAnchor !== undefined) {
        const ct = videoElement.currentTime
        const moved = Math.abs(ct - quotaAnchor.time) >= 1 || activeKeyframe(ct) !== quotaAnchor.keyframe
        const waiting = !videoElement.paused && videoElement.readyState <= HTMLMediaElement.HAVE_CURRENT_DATA && Date.now() - quotaAnchor.at >= 1_000
        if (!moved && !waiting) return
        quotaAnchor = undefined
      }
      // the sound in hand plays on until the next piece is there, and the pictures are decoded meanwhile
      if (!pending && pictures && ahead && !ahead.there && !pictures.needsAudio && runwayFrom(bufferAnchor()) > 0.5) {
        resting = false
        return
      }
      // A full packet queue belongs to the other reader. Let video wake
      // us once it consumes packets, even past the normal read-ahead cap.
      if (!pending && !pictures?.needsAudio && (finished || stoppedAtBufferedEnd || !needsData() || (pictures?.audioBlocked && !soundless()))) return
      const generation = ++readGeneration
      const seekAtStart = seekGeneration
      const stale = () => destroyed || generation !== readGeneration || seekAtStart !== seekGeneration
      reading = true
      try {
        if (!pending || gathering()) {
          if (pictures && soundless()) {
            if (silent) guessDuration(picturesRead.pts, picturesRead.offset)
            // read() on a silent file only delivers subtitles. A full video
            // packet queue must never prevent the synthetic clock advancing.
            if (silent && !readDone && (pictures.needsAudio || (metadata.subtitles?.length && !pictures.audioBlocked))) {
              const result = await remuxer.read()
              if (stale() || readFailed()) return
              pictures.audioRead(result.backpressure)
              if (result.subtitles?.length) subtitles.pushFragments(result.subtitles)
              readDone = result.finished
            }
            const place = bufferAnchor()
            // a file that was cut names its old length, and only a picture tells that the film goes as far as a jump led. From
            // there on the clock does not wait for a slow decoder
            if (pictures.horizon <= (place > filled ? place : lastSeekPosition) && !pictures.ended) return
            const end = pictures.end ?? namedEnd
            // the browser moves a playhead behind the last picture back to it, once the source ends there
            const from = filled > end + 0.01 ? Math.max(0, end - 0.1) : place > end ? filled : Math.max(filled, place)
            // what is loaded stays: it can be sound, and Firefox never ends a film whose last sound it gets a second time
            filled = getTimeRanges(sourceBuffer).find((range) => range.start <= from && from < range.end)?.end ?? from
            if (silent && pictures.end && filled > pictures.end + 0.1) {
              lastAppendedEnd = pictures.end
              await unbufferRange(pictures.end, Infinity)
              return
            }
            // after sound that ended only the next second is filled, for the film can be over before the length it names
            const ahead = silent && end < Infinity ? end : Math.ceil(place + 1)
            const piece = silence(filled, Math.min(end, ahead))
            if (!piece) {
              if (pictures.ended || end - filled < 0.01) { finished = true; trackAppendedEnd() }
              return
            }
            pending = piece
          } else {
            const over = skipTo
            skipTo = undefined
            const next = over === undefined ? remuxer.read() : remuxer.seek(over)
            resting = runwayFrom(bufferAnchor()) >= LOAD_AHEAD
            if (pending) {
              // a read that hangs holds back neither what is there nor a viewer who pauses
              await Promise.race([next.catch(() => {}), gathered()])
              if (stale()) return
              if (!gathering()) await flushPending()
            }
            const { data, offset, pts, duration, subtitles: fragments, finished: done, backpressure } = await next
            if (stale() || readFailed()) return
            if (over !== undefined) {
              onOutput?.({ type: 'run', pts: metadata.timestampOffset, from: pts })
              fresh = true
            } else if (!missing) complete.add(pictures ? activeKeyframe(pts) : pts)
            guessDuration(pts, offset)
            pictures?.audioRead(backpressure)
            readDone = done
            if (done) {
              finished = overAt(pts + duration)
              pendingBufferedEnd = undefined
            }
            if (fragments?.length) subtitles.pushFragments(fragments)
            if (data.byteLength) onOutput?.({ type: 'fragment', data })
            if (done) onOutput?.({ type: 'end' })
            const piece = { data, pts, duration }
            if (data.byteLength && !leaveOut(piece)) pending = pending ? joined(pending, piece) : piece
            else if (!pending) {
              if (done) trackAppendedEnd()
              return finished || !data.byteLength ? undefined : bufferAnchor()
            }
            noteHole(pending)
          }
          pendingAttempts = 0
        }
        const end = pending.pts + pending.duration
        if (gathering()) return end
        if (behindHole(pending)) return
        await flushPending()
        if (!stale()) tellOfReads()
        return stale() || pending ? undefined : end
      } catch (error) {
        if (stale() || !readFailed()) reportError(error, stale())
      } finally {
        if (generation === readGeneration) reading = false
      }
    }

    /** Reads on until the playhead has its runway. The timer that calls this then adds a piece at a time. */
    const pump = async () => {
      let end: number | undefined
      do end = await pumpOnce()
      while (end !== undefined && end < bufferAnchor() + SEEK_RUNWAY)
    }

    /**
     * A remuxer seek is expensive out of proportion to what it looks like: libav tears down and rebuilds
     * BOTH the input and the output context and re-runs write_header, because the fragmented mp4 muxer
     * cannot rewind. Skipping it when the target is already playable is most of what a seek costs.
     *
     * Buffered alone is not enough: the range holding the target has to reach the last remuxer position,
     * since the reader is somewhere ahead of it and a gap between them can never be filled without a seek,
     * so playback would stall at the end of this range instead. A target behind that position is just as
     * safe once its range reaches it: seeking there anyway re-read the target's whole GOP over buffered
     * data, and a quick seek forward during that re-read showed a frame from 15 s away in Chrome 155
     * (measured 2026-10-23).
     * Nor is reaching it enough: the range can be an island ahead of the reader, so the target also needs
     * its runway, or the element plays to the island's end and waits there until the reader has read the
     * whole gap, which over a torrent is as long as downloading it.
     */
    const alreadyPlayable = (time: number) => readsOn(time)
      || (getTimeRanges(sourceBuffer).some((r) => r.start <= time && time < r.end && r.end >= lastSeekPosition) && hasRunway(time))

    /**
     * Whether the reader goes on where the range holding a position ends, give or take the second that one track can have
     * more than the other. Then nothing there is read again.
     */
    const readsOn = (time: number) => !pictures && !finished && !seeking && !reanchorOnPump
      && getTimeRanges(sourceBuffer).some((r) => r.start <= time && time < r.end && Math.abs(r.end - filled) < 1)

    /**
     * Whether the element can play from a GIVEN time without a fetch.
     *
     * Exact. A seek that lands before a range waits there for good once the gap passes 60 to 90 ms in
     * Chrome 153, or 250 to 300 ms in Firefox 151 (24 fps fixtures, measured 2026-10-11).
     */
    const playableAt = (time: number) =>
      getTimeRanges(sourceBuffer).some((r) => r.start <= time && time < r.end)

    /** Seconds of contiguous data past a position that make it safe to play from. */
    const runwayFrom = (time: number) => {
      const range = rangeAt(time)
      return range ? range.end - time : 0
    }

    /**
     * Whether a position has its runway, which stops at the end of the file while the end is in the buffer.
     *
     * No target in the last 3 s can have the full runway, and re-positioning the remuxer there re-appends
     * over the buffered end, after which Firefox 151 stays at the end and never fires `ended`: its demuxer
     * had read the track's last frame, and once that frame is replaced it waits for one starting at the
     * track's end. So the end counts while it is buffered, even with the reader re-reading toward it after
     * a seek back (measured 2026-10-12). The end is the furthest append, the one `endOfStream` waits on,
     * never the declared duration: that is the longer track, while an open MediaSource's `buffered` ends at
     * the shorter one, and evict() reopens it on every trim (measured 2026-10-11).
     */
    const hasRunway = (time: number) => runwayFrom(time) >= SEEK_RUNWAY || (endInBuffer() && atEnd(time))

    const endBufferedInSource = () =>
      lastAppendedEnd > 0 && (getTimeRanges(sourceBuffer).at(-1)?.end ?? 0) >= lastAppendedEnd - 0.1
    const strictlyAtBufferedEnd = (time: number) =>
      time >= lastAppendedEnd - 0.1 ||
      getTimeRanges(sourceBuffer).some(
        (r) => r.start <= time && time < r.end && r.end >= lastAppendedEnd - 0.1,
      )
    const samePreparedEnd = (time: number) =>
      finished &&
      endAppended &&
      endBufferedInSource() &&
      strictlyAtBufferedEnd(time)
    const alreadyPrepared = (time: number) =>
      positioned &&
      (((seeking || runwayFrom(time) > 0) && Math.abs(time - lastSeekPosition) < 0.001) ||
        samePreparedEnd(time))

    /**
     * Put the data in place for a position the playhead has NOT moved to yet.
     *
     * Firefox wedges its own decoder when the element demuxes into a hole: the underrun requests a
     * drain, the drain completes, the re-prime that would flush the decoder never runs, and every
     * packet after that comes back `avcodec_send_packet error: End of file`. Seeking only after the
     * target has data removes the hole, and with it the drain and the whole failure.
     *
     * Measured on a standalone rig against a real 1080p stream: 7 wedges in 7 runs seeking the
     * ordinary way, 0 in 4 seeking this way. The control matters, because appending first also
     * delays the seek: delaying the seek by the same amount while appending nothing still wedged 4
     * out of 4, so it is the data and not the delay.
     *
     * Returns at once when the target already has its runway, so a seek into buffered ground costs
     * nothing. Otherwise the remuxer is positioned at the target, since the range holding it can be an
     * island the reader never extends. The CALLER owns the deadline: this can take as long as a read
     * takes, and over a torrent that is unbounded.
     */
    const prepareSeek = (time: number): Promise<void> => {
      if (destroyed || elementFailed || videoElement.error) return Promise.resolve()
      if (playableAt(time) && hasRunway(time)) return Promise.resolve()
      if (positioned && samePreparedEnd(time)) return Promise.resolve()
      if (
        activePrepare &&
        activePrepare.generation === seekGeneration &&
        Math.abs(activePrepare.time - time) < 0.001
      ) {
        return activePrepare.promise
      }
      // A drag still settling holds every read, so the runway would never be read, and its settle would then position the
      // remuxer back where the drag stopped. A seek back under 250 ms after a seek forward is one (Firefox 153 and 157,
      // 2026-10-23).
      if (dragTimer) clearTimeout(dragTimer)
      dragTimer = undefined
      preparing++
      prepareTarget = time
      if (pictures) preparedVideoTime = time
      const seekPromise = readsOn(time) ? undefined : seekTo(time)
      /*
       * Captured AFTER the seek starts, never before.
       *
       * `seekTo` bumps `seekGeneration` synchronously before its first `await`, so a generation read
       * before it is stale the moment it returns and every staleness check below fails on its first pass.
       * That silently disabled this entire loop: prepares came back in ~170ms with a 0.5s to 1.9s island
       * and the runway was never built at all.
       */
      const generation = seekGeneration
      const run = (async () => {
        try {
          await seekPromise
          // the reader that goes on can be at a piece already
          while (reading && !destroyed && generation === seekGeneration) await new Promise((resolve) => setTimeout(resolve, 20))
          /*
           * Then keep reading until there is something to PLAY, not merely something to land on.
           *
           * `remuxer.seek` returns a single chunk, so the first version of this left a small island:
           * the element arrived on covered ground, played through it in well under a second, and ran
           * dry there. That underrun drains the decoder exactly as a seek into a hole would, and it
           * wedged in production with every seek reporting itself as prepared. Preparing a point was
           * never the requirement; preparing a runway is.
           *
           * The caller's deadline bounds the wall clock.
           */
          if (!destroyed && generation === seekGeneration && !hasRunway(time)) await pump()
        } finally {
          preparing--
          if (prepareTarget === time) prepareTarget = undefined
          if (activePrepare?.generation === generation) activePrepare = undefined
        }
      })()
      activePrepare = { time, generation, promise: run }
      return run
    }

    /** Whether the element stops at a place for want of data after it, which it does a little before, and the more so the faster it plays. */
    const stopsBefore = (place: number) => place - videoElement.currentTime < 0.25 * Math.max(1, videoElement.playbackRate)
    let stoodAt: number | undefined
    let stuckSince: number | undefined
    let reportedSeek: number | undefined
    // Removing a damaged ending can make the browser move back to the new duration.
    // Rereading the target would append the damaged data and extend the film again.
    const shortened = () => lostFrom !== undefined && mediaSource.readyState === 'ended'
    /**
     * Where the film goes on for a playhead that stands before a stretch which the reader has passed, and found nothing
     * for. The place itself where a read from there may still bring something, or where the element has to begin anew.
     */
    const afterHole = () => {
      const time = videoElement.currentTime
      const { paused, readyState } = videoElement
      // currentTime changes before the seeking event. Until then the reader can be past a gap
      // the browser just made by eviction, even on a return to the reader's last seek position.
      if (videoElement.seeking && reportedSeek !== time) return
      // on its way to a place right behind what has loaded, WebKit 26.5 waits with a `readyState` of 3
      const still = time === stoodAt
      const stands = still && ((videoElement.seeking && !playableAt(time))
        || readyState <= (paused ? HTMLMediaElement.HAVE_METADATA : HTMLMediaElement.HAVE_CURRENT_DATA))
      stoodAt = time
      if (seeking || preparing > 0 || dragTimer !== undefined || failedAt !== undefined || reanchorOnPump) return
      const now = performance.now()
      if (pictures) {
        // Each time that Chromium 151 ran out of sound it waits for twice as much, up to 3 s, until the next jump. A heavy film
        // has a second of it at most while it stands: its reader may hold back no more pictures, and nobody takes one
        if (!stands || paused || !pictures.audioBlocked || stopsBefore(rangeAt(time)?.end ?? 0)) stuckSince = undefined
        else if (now - (stuckSince ??= now) > 500) {
          stuckSince = undefined
          return time
        }
        if (paused || !pending || pending.silent || pictures.next === undefined) return
        const next = Math.min(pending.pts, pictures.next)
        return next - time > HOLE ? next : undefined
      }
      // WebKit 18.4 can report playing between the ends of the two tracks without
      // advancing the clock. Let it play out first, even after a seek into the last frame.
      if (still && !paused && videoElement.playbackRate > 0 && shortened() && time >= lastAppendedEnd && time < videoElement.duration - 0.001) {
        if (now - (stuckSince ??= now) > 500) videoElement.currentTime = videoElement.duration
        return
      }
      if (!stands || (mediaSource.readyState === 'ended' && time >= videoElement.duration)) {
        stuckSince = undefined
        return
      }
      // A paused seek must show the requested frame. During playback even a seek can
      // stall just before a gap, with only 20 ms buffered in Chromium.
      const reached = (edge: number) => paused ? time >= edge : stopsBefore(edge)
      const known = [...holes].filter(([end, start]) => time < end - 0.05 && filled > start - 0.25)
      const ends = known.filter(([, start]) => reached(start)).map(([end]) => end)
      if (ends.length) return Math.min(...ends)
      const ranges = getTimeRanges(sourceBuffer)
      const loaded = ranges.some((r) => r.start <= time && !reached(r.end))
      const starts = ranges.map((r) => r.start).filter((start) => start - time > 0.1 && start < filled)
      const next = Math.min(...starts, ...known.map(([end]) => end))
      if (loaded || next === Infinity) {
        // Firefox 153 stood for good right before a damaged keyframe, 1 time in 180, without an error (2026-12-25)
        const stuck = !paused && !videoElement.seeking && !videoElement.ended && (loaded || mediaSource.readyState === 'ended')
        if (stuck && now - (stuckSince ??= now) > STUCK_MS) onElementError()
        return
      }
      return Math.abs(time - lastSeekPosition) > 0.1 ? time : next
    }
    /** Moves the playhead over a hole. The reader is behind it already, and reads on from there. */
    const crossHole = async () => {
      const end = afterHole()
      if (end === undefined) return
      if (pictures && end === videoElement.currentTime) {
        preparedVideoTime = videoElement.currentTime = end
        return
      }
      if (end === videoElement.currentTime) {
        await prepareSeek(end)
        if (!destroyed && videoElement.currentTime === end && hasRunway(end)) videoElement.currentTime = end
        return
      }
      // whether no more is loaded before the playhead has moved: another hole can follow at once
      const held = () => pending ? behindHole(pending) : finished
      const landing = () => {
        const range = getTimeRanges(sourceBuffer).find((r) => r.end > bufferAnchor())
        if (!range) return
        const start = Math.max(bufferAnchor(), range.start)
        // A second pass can have the whole tail in hand. No read will lengthen it.
        if (held() || range.end - start >= SEEK_RUNWAY || reachesEnd(range.end)) return start
      }
      crossing = end
      filled = Math.max(filled, end)
      preparing++
      // After playing up to a gap, evict the last second before adding the next part.
      // Otherwise Firefox sends the last few frames to VideoToolbox twice and decoding fails.
      // Keep them at a damaged ending, where they can be the last playable frames.
      const previous = lostFrom === undefined ? holes.get(end) : undefined
      if (!pictures && previous !== undefined && end - previous > HOLE && pending?.pts === end) {
        await remove(Math.max(0, previous - 1), previous).catch(() => {})
      }
      while (crossing !== undefined && !destroyed && !elementFailed && !held() && landing() === undefined) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      preparing--
      const time = crossing === undefined || destroyed ? undefined : landing()
      crossing = undefined
      if (time === undefined) return
      damage.from = damage.to = time
      if (pictures) preparedVideoTime = time
      videoElement.currentTime = time
    }

    /**
     * Whether the end of the film must not be signalled, since nothing of the rest can be shown. Where that is no more
     * than its last moments it ends there as if it was whole, else it stops with a message.
     */
    const stopsShort = () => {
      if (lostFrom === undefined) return false
      const moments = Math.max(filled, metadata.info.input.duration) - lostFrom < Math.min(LAST_MOMENTS, lostFrom)
      if (moments && rangeAt(lostFrom - BOUNDARY_SLACK)) {
        endAppended = true
        // the sound that was kept of the rest is not played out either
        unbufferRange(lostFrom, Infinity).catch(() => {})
        return false
      }
      if (moments && lastSeekPosition > 0) {
        // the film gets the length of what is loaded, and the browser moves the playhead back to there
        if (dragTimer === undefined) void prepareSeek(Math.max(0, Math.min(lostFrom, lastSeekPosition) - 0.1))
      } else if (getTimeRanges(sourceBuffer).some((range) => !stopsBefore(range.end))) {
        // the viewer may have gone back into it
        recovered()
      } else if (!outstandingError) giveUp()
      return true
    }

    /**
     * Where a drag reaches the consumer, at a rate a consumer can act on.
     *
     * `onSeek` moves the reader's download window, and the chrome moves the element on every
     * pointermove, so one drag across the bar used to reprioritise the source dozens of times a
     * second. Nothing a torrent starts survives being re-anchored at that rate, which is most of
     * why a scrub could leave the buffer empty for half a minute. Leading edge so a single seek
     * still moves the window at once, trailing edge so the position the drag ENDED on is the one
     * that sticks.
     */
    let lastSeekReport = 0
    let trailingFraction: number | null = null
    let trailingTimer: ReturnType<typeof setTimeout> | undefined
    const reportSeek = (fraction: number) => {
      const now = performance.now()
      const since = now - lastSeekReport
      if (since >= SEEK_REPORT_MS) {
        lastSeekReport = now
        trailingFraction = null
        onSeek?.(fraction)
        return
      }
      trailingFraction = fraction
      if (trailingTimer) return
      trailingTimer = setTimeout(() => {
        trailingTimer = undefined
        const pendingFraction = trailingFraction
        trailingFraction = null
        if (pendingFraction === null || destroyed) return
        lastSeekReport = performance.now()
        onSeek?.(pendingFraction)
      }, SEEK_REPORT_MS - since)
    }
    teardown.push(() => { if (trailingTimer) clearTimeout(trailingTimer) })

    /**
     * A drag is not a seek per pointermove, however many the element reports.
     *
     * The chrome moves the element on every pointermove, and every one of those used to start a
     * remuxer seek, which ABORTS the one already running. So during a drag none of them ever
     * finished: a measured drag over a torrent produced 315 seeks, zero `seeked`, and thirty
     * seconds in which not one byte reached the source buffer. An empty buffer for that long is
     * also what wedges firefox's decoder, so this is not only wasted work.
     *
     * A move that arrives on its own still seeks AT ONCE, so a click on the bar costs nothing and
     * nothing waits out a read that can run for tens of seconds over a torrent. Only a run of
     * moves is a drag, and a drag gets one seek when it settles, to wherever it actually stopped.
     */
    let lastSeekingAt = 0
    teardown.push(() => { if (dragTimer) clearTimeout(dragTimer) })

    const onSeeking = () => {
      if (destroyed || elementFailed || videoElement.error) return
      crossing = undefined
      const time = videoElement.currentTime
      reportedSeek = time
      if (shortened() && time >= videoElement.duration) return
      if (time < firstSeen && videoElement.paused) {
        videoElement.currentTime = firstSeen
        return
      }
      const duration = metadata.info.input.duration || videoElement.duration
      if (duration > 0) reportSeek(Math.min(Math.max(time / duration, 0), 1))
      // MSE can retain minutes of audio while the decoder retains just
      // five future frames. Only a prepare for this exact seek can be reused.
      if (pictures) {
        const prepared = preparedVideoTime
        preparedVideoTime = undefined
        pictures.move()
        if (prepared !== undefined && Math.abs(prepared - time) < 0.001 && positioned) return
        void seekTo(time)
        return
      }
      // Stamp before the playable check to recognize drags across buffered ground.
      const now = performance.now()
      const dragging = now - lastSeekingAt < DRAG_SETTLE_MS
      lastSeekingAt = now
      if (alreadyPlayable(time) || alreadyPrepared(time)) {
        if (dragTimer) {
          clearTimeout(dragTimer)
          dragTimer = undefined
        }
        return
      }
      if (dragTimer) clearTimeout(dragTimer)
      if (!dragging) {
        dragTimer = undefined
        void seekTo(time)
        return
      }
      dragTimer = setTimeout(() => {
        dragTimer = undefined
        if (destroyed) return
        // where the drag ENDED, which is the only position anyone is waiting on
        const settled = videoElement.currentTime
        if (alreadyPlayable(settled) || alreadyPrepared(settled)) return
        void seekTo(settled)
      }, DRAG_SETTLE_MS)
    }
    if (!elementFailed && !destroyed) {
      const onSeeked = () => { reportedSeek = undefined }
      videoElement.addEventListener('seeking', onSeeking)
      videoElement.addEventListener('seeked', onSeeked)
      teardown.push(() => {
        videoElement.removeEventListener('seeking', onSeeking)
        videoElement.removeEventListener('seeked', onSeeked)
      })
      if (!late) pictures?.start(0)
      if (!silent) {
        onOutput?.({
          type: 'init', data: metadata.data, audioMimeType: metadata.info.output.audioMimeType,
          audioStreamIndex: selectedAudio, videoCodec: details.videoCodec,
        })
        onOutput?.({ type: 'run', pts: metadata.timestampOffset, from: 0 })
      }
      if (metadata.subtitles?.length) subtitles.pushFragments(metadata.subtitles)
      onReady?.(prepareSeek)
    }

    if (managed && !elementFailed && !destroyed) {
      const onStartStreaming = () => {
        if (!elementFailed && !destroyed) pump().catch((error) => reportError(error, false))
      }
      const onBufferedChange = (event: Event) => {
        // Ignore our own evict() removals: in WebKit 26.5, bufferedchange fires before updateend on
        // remove() (so evicting > 0 catches our own trims) and fires with empty removedRanges on append.
        if (evicting > 0 || elementFailed || destroyed) return
        const removed = (event as BufferedChangeEvent).removedRanges
        if (!removed || removed.length === 0) return
        positioned = false
        const ct = bufferAnchor()
        const windowEnd = ct + secondsAhead()
        const bufferedEnd = getTimeRanges(sourceBuffer).at(-1)?.end ?? 0
        let needsReanchor = false
        for (let i = 0; i < removed.length; i++) {
          const start = removed.start(i)
          const end = removed.end(i)
          if (pendingBufferedEnd && start < pendingBufferedEnd.to && end > pendingBufferedEnd.from) {
            pendingBufferedEnd = undefined
          }
          if (
            (start < windowEnd && end > ct) ||
            (lastAppendedEnd > 0 && end >= lastAppendedEnd - 0.1 && bufferedEnd < lastAppendedEnd - 0.1)
          ) {
            needsReanchor = true
            break
          }
        }
        if (!needsReanchor) return
        finished = false
        reanchorOnPump = true
        pending = null
        pendingAttempts = 0
        pump().catch((error) => reportError(error, false))
      }
      mediaSource.addEventListener('startstreaming', onStartStreaming)
      sourceBuffer.addEventListener('bufferedchange', onBufferedChange)
      teardown.push(() => {
        mediaSource.removeEventListener('startstreaming', onStartStreaming)
        sourceBuffer.removeEventListener('bufferedchange', onBufferedChange)
      })
    }

    if (!elementFailed && !destroyed) {
      const interval = setInterval(() => {
        // Nothing below can succeed against a failed element, and retrying only buries the real error.
        if (elementFailed || videoElement.error) return
        pictures?.tick()
        evict().catch(() => {})
        void crossHole()
        fontsMayLoad = subtitles.usesFonts() && !start.filling()
        if (fontsMayLoad) fontTurn?.()
        pump().catch((error) => reportError(error, false))
        // Every remove() puts the MediaSource back to 'open', so the end has to be re-armed, though not while a remuxer
        // seek runs: queued behind a remove() and run after a move had started one, it came before that seek's append over
        // the end, and Firefox 151 then sometimes waited at the end for good (4 of 1060 end moves, measured 2026-10-12)
        if (endInBuffer() && !pending && atEnd() && mediaSource.readyState === 'open' && !stopsShort()) endOfStream(() => !seeking).catch(() => {})
      }, PUMP_MS)
      teardown.push(() => clearInterval(interval))
    }

    return {
      destroy: runTeardown,
      prepareSeek,
      videoElement,
      selectSubtitleStream: (streamIndex: number | undefined) => subtitles.selectStream(streamIndex),
      setExternalSubtitleTrack: (assContent: string) => subtitles.setExternalTrack(assContent),
      setExternalSupSubtitleTrack: (bytes: Uint8Array) => subtitles.setExternalSupTrack(bytes),
      clearExternalSubtitleTrack: () => subtitles.clearExternalTrack(),
      setSubtitleOffset: (offsetSeconds: number) => subtitles.setTimeOffset(offsetSeconds),
      setSubtitleRenderHeight: subtitles.setMaxRenderHeight,
      setSubtitleDialogueFont: subtitles.setDialogueFont,
      setSubtitleSimpleMode: subtitles.setSimpleMode,
      subtitleCues: () => subtitles.getCues(),
      relayoutSubtitles: () => { pictures?.layout(); subtitles.relayout() },
      indexes: metadata.indexes ?? [],
      chapters: metadata.chapters ?? [],
      // a file that names no rate, as browsers record WebM, comes with its clock's instead: 1000 ticks a second or more
      fps: metadata.videoInfo.fps < 1000 ? metadata.videoInfo.fps : 0,
      details,
      duration: metadata.info.input.duration,
      videoMimeType: metadata.info.output.videoMimeType,
      audioMimeType: metadata.info.output.audioMimeType,
    }
  } catch (error) {
    runTeardown()
    if (!opening || (error as Partial<LabelledError>).label) throw error
    throw labelledError('Reading the video file failed', undefined, { cause: error })
  }
}
