import type { SoundOutput } from '../audio/sound-output'
import type { SoundPreset } from '../audio/sound-presets'
import type { MediaChapter, MediaDetails, MediaIndex, PictureInPictureMode, SubtitleCue, ThumbnailImage } from '../engine'
import type { SubtitleFontPreset } from '../engine/subtitle-format'
import type { Picture } from '../engine/picture'
import type { SubtitlePosition } from '../utils/external-subtitles'
import type { SleepTimer } from './hooks/use-sleep-timer'
import type { DelegatedSelection, PlayerMedia } from './media'
import type { PlayerSettings } from './settings'

import { definePlayerFeature } from '@videojs/core/dom'
import { normalizeSeekRanges } from '../utils/seek-window'

/** Control inside the subtitles menu to find additional external subtitles. */
export type BrowseSubtitles = {
  /** Custom label shown for this action; falls back to the localized default label. */
  title?: string
  /** Invoked when the viewer chooses to find more subtitles. */
  request: () => void
}

/** A moment of the media the viewer saved, in seconds. Without a title it goes by a name of the player's. */
export type Bookmark = { time: number, title?: string }

/**
 * One row of a track menu, already named.
 *
 * Labelled by whoever writes it rather than by the menu, because the two writers know different
 * things: the engine has a language tag and a title to disambiguate between, while a source that
 * owns its own player hands over a label it has already decided on. The id is opaque here for the
 * same reason, a libav stream index one way and a site's own track id the other.
 */
export type TrackChoice = {
  id: string | number
  label: string
  /** Distinguishes muxed/site-provided subtitle tracks (`native`) from sidecar tracks (`external`). */
  kind?: 'native' | 'external'
  /**
   * Offered but not selectable, so the menu shows it and refuses the click.
   *
   * Hiding it instead would be worse: a source that lists a dub it cannot currently serve is telling
   * the viewer the dub exists, and a menu that silently omits it looks like the source has nothing.
   */
  disabled?: boolean
}

/**
 * One failure, kept so it can be read back and copied out long after playback recovered from it.
 *
 * Flattened to strings at the moment it happens rather than held as the `Error`: this is a report,
 * the cause chain is most of what makes it useful, and an `Error` in a store is a live object whose
 * `cause` may be a `MediaError` that reads differently once the element has moved on.
 */
export type PlaybackErrorEntry = {
  /** Wall clock of the FIRST of them, so the report can be read next to a console log. */
  at: number
  /** Wall clock of the most recent one. Equal to `at` until a repeat has folded into this row. */
  lastAt: number
  /**
   * How many times in a row this exact failure happened.
   *
   * A source that stays broken reports the same sentence every few seconds for as long as it stays
   * broken, so consecutive identical failures fold into one row rather than filling the panel with a
   * wall of one message. This is also what keeps the list from growing without end in that case,
   * since there is no ceiling on how many failures are kept.
   */
  count: number
  /** Seconds into the media, at the first of them, which is usually the first question asked. */
  atMediaTime?: number
  message: string
  /** The `cause` chain, already unwound, one line per level. */
  detail?: string
  /** Whether the pipeline came back from it by itself. */
  recovered: boolean
}

/**
 * A byte span of the file the consumer has in hand, mapped onto the timeline through the keyframe
 * index, because a file's download percentage is not its playback percentage.
 */
export type DownloadedRange = {
  startByteOffset: number
  endByteOffset: number
}

/** A box in viewport coordinates, as `getBoundingClientRect` reports it. */
export type ViewportBox = {
  left: number
  top: number
  width: number
  height: number
}

/**
 * The picture in picture control of a media the player does not own, which the host enters from its
 * own document (see `PassThroughPictureInPicture`).
 *
 * Armed means a click on the control goes through it to whatever the host renders below, so the
 * chrome lays a layer over everything else with a hole at `armed`: inside the hole every pointer event
 * belongs to the host's document, and the layer is how this one learns the pointer has left it.
 */
export type PassThroughControl = {
  /** Between the media's `enterpictureinpicture` and `leavepictureinpicture`. */
  active: boolean
  /** The control's box while a click on it is let through, undefined otherwise. */
  armed?: ViewportBox
  /**
   * Lets a click at `box` through to the host, and tells the host it is armed. For the pointer
   * arriving on the control. Does nothing while the media has no metadata yet (`readyState` below 1)
   * or has an `error`, since the host's request would be refused and the click lost with it.
   */
  arm: (box: ViewportBox) => void
  /**
   * Takes the click back, and tells the host it is disarmed if it had been told it was armed. For the
   * pointer leaving the control; also done here on entering picture in picture, on a touch, and when
   * the control stops being offered.
   */
  disarm: () => void
  /** Leaves picture in picture through the media. */
  exit: () => void
}

/** Subtitle timing and simple overlay controls rendered from the captions menu. */
export type SubtitleSettingsControl = {
  offset: number
  setOffset: (offset: number) => void
  simpleMode: boolean
  simpleModeAvailable: boolean
  setSimpleMode: (enabled: boolean) => void
  renderHeight: number
  setRenderHeight: (height: number) => void
  fontPreset: SubtitleFontPreset
  setFontPreset: (preset: SubtitleFontPreset) => void
  fontScale: number
  setFontScale: (scale: number) => void
  backgroundOpacity: number
  setBackgroundOpacity: (opacity: number) => void
  position: SubtitlePosition | null
  resetPosition: () => void
}

/** The moments the viewer saved, listed among the chapters and marked on the seek bar (see `bookmarks`). */
export type BookmarksControl = {
  /** Sorted by time. */
  moments: readonly Bookmark[]
  /** Hands the host the whole new list. Absent when it keeps none: there is then nothing to save, rename or remove. */
  change?: (moments: Bookmark[]) => void
}

/** The settings menu's volume normalizer switch, for a player that offers one (see `normalizeVolume`). */
export type VolumeNormalizerControl = {
  enabled: boolean
  /** False once the engine refused to route the element, which then plays exactly as it did. */
  available: boolean
  setEnabled: (enabled: boolean) => void
}

/** The settings menu's "Sound" page, for a player whose sound can be changed. */
export type SoundPresetsControl = {
  /** null for the original sound. */
  chosen: SoundPreset | null
  choose: (preset: SoundPreset | null) => void
}

/** The settings menu's "Sound output" page, for a player whose sound this browser can send to another device. */
export type SoundOutputControl = {
  /** null for the system's default, on every player of the page. */
  chosen: SoundOutput | null
  /** The devices to choose from besides the default, undefined until any is known. */
  outputs: SoundOutput[] | undefined
  /** Looks for them. The browser may ask the viewer something first, so only call it in their press. */
  find: () => Promise<void>
  /** Rejects when the browser refuses, and the sound is then on the default. */
  choose: (output: SoundOutput | null) => Promise<void>
}

/** The settings menu's "Autoplay next episode" switch, for a host or an embedder that offers one (see `autoplayNext`). */
export type AutoplayNextControl = {
  enabled: boolean
  setEnabled: (enabled: boolean) => void
}

/** The settings menu's sleep timer, for a host or an embedder that offers one (see `sleepTimer`). */
export type SleepTimerControl = {
  /** null while it is off. */
  value: SleepTimer | null
  setValue: (value: SleepTimer | null) => void
}

/** The settings menu's ambient mode switch, shown when `ambientMode` is not `null` and a readable `<video>` exists. */
export type AmbientModeControl = {
  enabled: boolean
  setEnabled: (enabled: boolean) => void
}

/** The settings menu's Picture page, whose choices last until the next media and are not saved. */
export type PictureControl = Picture & {
  /** Turns the picture a quarter clockwise. */
  rotate: () => void
  /** Swaps left and right as they are on screen, so a `turn` of 90 becomes 270 and the other way round. */
  toggleMirror: () => void
  setFill: (fill: boolean) => void
  /** null while the picture is as the file has it. */
  reset: (() => void) | null
}

/** Frame screenshot action offered when the player owns or shares a readable same-document video element. */
export type SnapshotControl = {
  /** True when a subtitle track is currently selected so a subtitle-composited option makes sense. */
  hasSubtitles: boolean
  capture: (includeSubtitles?: boolean) => Promise<void>
}

/**
 * Everything about the source that the chrome reads, carried on the player store next to the built-in
 * playback state so a component never has to know which of two channels owns a field.
 *
 * The store is the single reader surface; the React layer is the single writer, through
 * `setSourceState`.
 */
export type SourceState = {
  /** Shown top left over the video. */
  title?: string
  /** Total byte length of the source. */
  size?: number
  downloadedRanges?: DownloadedRange[]

  /** Keyframe index of the input, which turns a downloaded byte range into a time range. */
  indexes: MediaIndex[]
  /**
   * Named spans of the timeline, drawn as segments on the seekbar. Empty when the source has none.
   *
   * Ordered by start and non-overlapping, which is what the seekbar assumes. They need not cover the
   * whole duration: the engine passes on whatever the container declared, and a caller-supplied list
   * is whatever the caller knows.
   */
  chapters: MediaChapter[]
  /** null when the host neither passes any nor keeps those the viewer saves, and in a live stream. */
  bookmarks: BookmarksControl | null
  /** Container video frame rate in frames per second when known to the local pipeline. */
  frameRate?: number
  /** What the settings menu's details page shows. null while nothing is known of the media. */
  details: MediaDetails | null
  thumbnails: ThumbnailImage[]
  /**
   * Answers for one time directly, when the source has a storyboard it can index but not enumerate.
   * Falls back to scanning `thumbnails` when absent, which is what the engine's generator fills.
   */
  thumbnailAt?: (time: number) => ThumbnailImage | undefined
  /**
   * Where the pointer is on the seekbar, so the preview under it is generated before the rest.
   *
   * Generation otherwise walks the file start to end, so pointing at the last third of a long video
   * means waiting out everything before it. Called on every pointermove, which is why it is a
   * callback on the store rather than a piece of state: a hover time held in the store would
   * re-render every subscriber for each move.
   *
   * A no-op on a source that brings its own storyboard, and until the generator has booted.
   */
  requestThumbnail: (time: number | undefined) => void
  /**
   * True while the seekbar shows what is under the pointer: the time, the chapter and the thumbnail.
   *
   * Written by the seekbar when that opens and closes, never per move, for the reason above. Read by
   * whatever else the chrome draws in the space above the bar, which steps aside meanwhile.
   */
  seekPreview: boolean

  /**
   * Both selectors may answer with a promise, and the menu waits on it.
   *
   * The engine switches a track by pointing the pipeline at another stream, which is immediate and
   * cannot fail, so locally these return nothing. A source that owns its own player is the opposite
   * case: the switch is a round trip through somebody else's UI and takes seconds, and it can lose.
   * A menu that closed on the click would report a selection that has not happened, and a rejection
   * with nothing awaiting it is an unhandled rejection rather than an error the viewer ever sees.
   */
  subtitleTracks: TrackChoice[]
  /** undefined means subtitles are off. */
  selectedSubtitleTrack: string | number | undefined
  selectSubtitleTrack: (id: string | number | undefined, byApp?: boolean) => void | Promise<void>
  /** What the row that turns subtitles off is called, when the source would rather name it itself. */
  subtitleOffLabel?: string
  /**
   * The lines of the selected track sorted by start, of one in the file those read so far. Empty when its text is not
   * known here. A callback, as `requestThumbnail` is, since the list grows with every part of the file that arrives. It is
   * another one once lines from before a jump were found.
   */
  subtitleCues: () => readonly SubtitleCue[]
  browseSubtitles: BrowseSubtitles | null

  audioTracks: TrackChoice[]
  selectedAudioTrack: string | number | undefined
  selectAudioTrack: (id: string | number) => void | Promise<void>

  /** The settings menu's quality choices, from a media the player does not own. null when none are offered. */
  quality: DelegatedSelection | null

  /** Chrome auto-hide. True means the controls, title and cursor are hidden. */
  hideUI: boolean
  setHideUI: (hide: boolean) => void

  /**
   * Whether there is anything loaded to play at all.
   *
   * Not the same question as `ready`, which is about a source that HAS been handed over and is still
   * booting. This one separates that from having been given nothing, and the chrome needs the
   * difference: idle-hiding with no media leaves a black rectangle with no controls, no title and no
   * cursor, and no way back, since the only thing that reveals the chrome again is a pointer move over
   * a player the viewer has no reason to think is there.
   *
   * Written by the React layer, which is the only place both arms are visible: bytes for a local
   * source, an element for a media this player does not own.
   */
  hasMedia: boolean

  /**
   * Owned here, not by `pip`: that watches the media element, and the window holds a mirror, or the
   * whole player.
   *
   * null means the control is not offered at all. Locally that is "no element yet". For a media the
   * player does not own it is always null, because a request made from this document is refused: the
   * compositing this does needs a local element to draw, and the browser wants a gesture in the
   * media's own document. `passThroughPictureInPicture` is that arm's control instead.
   */
  togglePictureInPicture: (() => void) | null
  /**
   * The picture in picture control for a media the player does not own, when the host opted in with
   * `pictureInPicture` and the viewer points with something that hovers. null otherwise, which is
   * always the case for a local source.
   */
  passThroughPictureInPicture: PassThroughControl | null

  /**
   * Which shape the control takes. `document` moves the whole player into a Document Picture-in-Picture
   * window. `window` opens one off a composite of the picture and the subtitles. `burn-in` cannot, and
   * instead paints the subtitles into the picture so the BROWSER'S own control carries them; the viewer
   * presses that one afterwards, so the button has to say something different. null means no control.
   */
  pictureInPictureMode: PictureInPictureMode | 'document' | null
  /** Burn-in only. True while the composite is the picture on screen. */
  burnedInSubtitles: boolean
  /** Document mode only. True while the player is in its picture in picture window, where fullscreen cannot open. */
  inPictureInPictureWindow: boolean

  /** null when the player offers no volume normalizer: a media it does not own, or no `normalizerWorkletUrl`. */
  volumeNormalizer: VolumeNormalizerControl | null

  /** null where the player's sound cannot be changed, which is where the volume normalizer cannot work either. */
  soundPresets: SoundPresetsControl | null

  /** null where the browser cannot switch the output of what plays now. */
  soundOutput: SoundOutputControl | null

  /** null when neither the host nor an embedder offers the switch. */
  autoplayNext: AutoplayNextControl | null

  /** null when neither the host nor an embedder offers one. */
  sleepTimer: SleepTimerControl | null

  /** null when `ambientMode={null}` or when the player has no readable `<video>` element. */
  ambientMode: AmbientModeControl | null

  /** null when the player has no `<video>` element to turn: a media in another document, or one that is not a video. */
  picture: PictureControl | null

  /** null when the player cannot capture a frame from the active media. */
  snapshot: SnapshotControl | null

  /** Transient monochrome confirmation pill text shown over the video. */
  statusToast: string | null

  /** Shows a transient monochrome confirmation pill over the video. */
  showToast: (text: string) => void

  /** Seek step duration in seconds (1 to 50) shared by arrow keys, double-tap seek, and Shift+scroll. */
  seekStep: number

  /** Updates the viewer's seek step duration. */
  setSeekStep: (step: number) => void

  /** Custom keyboard shortcut overrides keyed by shortcut id. */
  keybinds: Record<string, string[]>

  /** Updates one key slot of a shortcut id (stripping conflicts from other custom overrides). */
  setKeybind: (id: string, index: number, key: string) => void

  /** Clears all custom keyboard shortcut overrides. */
  resetKeybinds: () => void

  /** Live playback stats overlay toggle; null when no same-document video element is active. */
  statsOverlay: { visible: boolean, toggle: () => void } | null

  /** Minimal UI mode toggle hiding non-essential chrome during playback. */
  minimalUi: { enabled: boolean, setEnabled: (on: boolean) => void } | null

  /** Subtitle timing offset, simple mode, and appearance controls. */
  subtitleSettings: SubtitleSettingsControl | null

  /** Local file-picker callback to load sidecar subtitles from a tap/click; null when unsupported. */
  pickSubtitleFiles: ((files: File[]) => void) | null

  /** Accepted file extensions for the subtitle file picker. */
  subtitleFileAccept: string

  /** Tells the app what the viewer chose, for a control whose value lives on the media rather than in here. */
  keepSettings: (change: PlayerSettings) => void

  /**
   * Move the playhead, letting the pipeline get the data there first.
   *
   * The chrome calls this instead of the player's own `seek`, because an element that demuxes into a
   * hole is what wedges firefox's decoder: the underrun drains it and nothing ever flushes it again.
   * Waiting is bounded by a deadline, so a source that cannot answer in time costs that deadline and
   * not the whole read.
   *
   * `now` moves at once without waiting, as a scrub following the pointer does. Any call replaces a seek still
   * waiting for its data.
   *
   * Undefined for a media this player does not own, where there is no pipeline to prepare and the
   * caller should seek directly.
   */
  requestSeek?: (time: number, now?: boolean) => void

  /**
   * One frame back or forward, pausing first. Undefined for a media whose frames this document cannot see, unless its
   * host steps it (the remote arm's `stepFrame`).
   */
  stepFrame?: (direction: 1 | -1) => void

  /** True while the attached media reports an infinite (live) duration. */
  isLive: boolean
  /** Normalized contiguous `[start, end]` seekable spans while `isLive` is true. */
  liveSeekable: [number, number][]

  /** Incremented whenever a host, window blur, or parent embedder asks open menus to dismiss. */
  menuBlurSeq: number
  /** Dismisses any open control-bar menus (Settings, Subtitles, Errors). */
  blurMenus: () => void

  /** Set when the pipeline fails. Cleared when it recovers. */
  playbackError: unknown
  /**
   * Every failure this source has had, oldest first, whether or not the viewer ever saw one.
   *
   * `playbackError` is the CURRENT state and is cleared on recovery, so on its own it hides exactly
   * the failures worth knowing about: a media element that firefox wedged is rebuilt and playback
   * carries on, leaving no trace anywhere. This is the record, and the control bar offers it only
   * once there is something in it.
   */
  playbackErrors: PlaybackErrorEntry[]
  /** Whether the engine has produced its first media segment. */
  ready: boolean

  /**
   * Where a seek is headed while the element has not arrived there yet, in seconds.
   *
   * The element's own `currentTime` does not move until it can present the frame, which on a long
   * GOP is a few hundred milliseconds after the click. Reading it directly leaves the seekbar and
   * the clock sitting at the old position for that whole time, which reads as the player ignoring
   * the click. The chrome shows THIS instead while it is set, so the bar and the clock answer at
   * once and the spinner says the picture is still coming.
   *
   * Undefined whenever no seek is outstanding, which is almost always.
   */
  seekingTo?: number

  /**
   * The write seam, wired in `attach`. Only the React layer calls it.
   *
   * It is a no-op until the media element attaches. Every caller writes either from an engine
   * callback or after `startPlayback` resolves, both of which are far later than attach, and the one
   * synchronous write is a reset to the values the defaults below already hold.
   */
  setSourceState: (partial: Partial<SourceState>) => void
}

const LIVE_SYNC_EVENTS = [
  'loadstart',
  'loadedmetadata',
  'loadeddata',
  'durationchange',
  'timeupdate',
  'progress',
  'seeking',
  'seeked',
  'canplay',
  'emptied',
] as const

const rangesEqual = (a: readonly [number, number][], b: readonly [number, number][]) =>
  a.length === b.length && a.every(([start, end], index) => start === b[index]![0] && end === b[index]![1])

const initialState: SourceState = {
  indexes: [],
  chapters: [],
  bookmarks: null,
  frameRate: undefined,
  details: null,
  thumbnails: [],
  requestThumbnail: () => {},
  seekPreview: false,
  subtitleTracks: [],
  selectedSubtitleTrack: undefined,
  selectSubtitleTrack: () => {},
  subtitleCues: () => [],
  browseSubtitles: null,
  audioTracks: [],
  selectedAudioTrack: undefined,
  selectAudioTrack: () => {},
  quality: null,
  hideUI: false,
  setHideUI: () => {},
  hasMedia: false,
  togglePictureInPicture: null,
  passThroughPictureInPicture: null,
  pictureInPictureMode: null,
  burnedInSubtitles: false,
  inPictureInPictureWindow: false,
  volumeNormalizer: null,
  soundPresets: null,
  soundOutput: null,
  autoplayNext: null,
  sleepTimer: null,
  ambientMode: null,
  picture: null,
  snapshot: null,
  statusToast: null,
  showToast: () => {},
  seekStep: 5,
  setSeekStep: () => {},
  keybinds: {},
  setKeybind: () => {},
  resetKeybinds: () => {},
  statsOverlay: null,
  minimalUi: null,
  subtitleSettings: null,
  pickSubtitleFiles: null,
  subtitleFileAccept: '.srt,.vtt,.ass,.ssa,.sup',
  keepSettings: () => {},
  playbackError: null,
  playbackErrors: [],
  ready: false,
  isLive: false,
  liveSeekable: [],
  menuBlurSeq: 0,
  blurMenus: () => {},
  setSourceState: () => {},
}

export const sourceFeature = definePlayerFeature({
  name: 'source',
  state: ({ set, get }) => ({
    ...initialState,
    blurMenus: () => set({ menuBlurSeq: ((get().menuBlurSeq as number | undefined) ?? 0) + 1 }),
  }),
  attach({ target, signal, set, get }) {
    const media = target.media as PlayerMedia | undefined
    const syncLive = () => {
      const current = get()
      // a file has an end, also while its length is not known yet
      const nextLive = media?.duration === Number.POSITIVE_INFINITY && !current.size
      const nextRanges = nextLive ? normalizeSeekRanges(media.seekable) : []
      if (current.isLive === nextLive && rangesEqual(current.liveSeekable, nextRanges)) return
      set({ isLive: nextLive, liveSeekable: nextRanges })
    }
    set({
      setSourceState: (partial) => set(partial),
      // needs nothing from the pipeline, so it is answered here rather than pushed in from React
      setHideUI: (hideUI) => set({ hideUI }),
    })
    syncLive()
    if (media) {
      for (const event of LIVE_SYNC_EVENTS) {
        media.addEventListener(event, syncLive, { signal })
      }
    }
  },
})
