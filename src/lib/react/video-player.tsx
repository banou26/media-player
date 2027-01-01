/// <reference types="@emotion/react/types/css-prop" />
import type { ReactNode } from 'react'
import type { AmbientArea, AmbientFillMode, AmbientModeOptions, ExternalSubtitleFormat, MediaChapter, SubtitleCue } from '../engine'
import type {
  Bookmark, BrowseSubtitles, DownloadedRange, SoundPresetsControl, TrackChoice, VolumeNormalizerControl,
} from './source-feature'
import type { DelegatedTracks, ExternalThumbnails, PassThroughPictureInPicture, PlayerMedia } from './media'
import type { ExposePlayerOptions } from '../remote'
import type { SwitchableLayer, VideoLayer } from './components/video-layer'
import type { PlayerSettings } from './settings'
import type { SleepTimer } from './hooks/use-sleep-timer'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { css } from '@emotion/react'
import { useContainerAttach, useMediaAttach } from '@videojs/react'

import { captureSnapshot, downloadSnapshot, snapshotFilename } from '../engine/snapshot'
import { coerceAmbientArea, coerceAmbientFillMode, coerceAmbientSpread } from '../engine/ambient'
import { isFilling, wantedLinesOf } from '../engine/playback'
import { videoSize } from '../engine/video-surface'
import { Player, usePlayer } from './player'
import { PlayerWindowContext } from './player-window'
import { usePlayback } from './hooks/use-playback'
import { useFrameStep } from './hooks/use-frame-step'
import { useSeekThumbnails } from './hooks/use-thumbnails'
import { usePicture } from './hooks/use-picture'
import { useScreenTurn } from './hooks/use-screen-turn'
import { useBehindWindow, usePictureInPicture } from './hooks/use-picture-in-picture'
import { usePassThroughPictureInPicture } from './hooks/use-pass-through-picture-in-picture'
import { useVolumeNormalizer } from './hooks/use-volume-normalizer'
import { useSoundOutput } from './hooks/use-sound-output'
import { useServedPlayer } from './hooks/use-served-player'
import { useSleepTimer } from './hooks/use-sleep-timer'
import { useVisibilityPlayback } from './hooks/use-visibility-playback'
import { useWakeLock } from './hooks/use-wake-lock'
import { useRemoteTracks } from './hooks/use-remote-tracks'
import { createPlaybackTap } from '../audio/playback-tap'
import { canSwitchRouted } from '../audio/sound-output'
import { SOUND_PRESETS } from '../audio/sound-presets'
import { LayersContext, useVideoLayer, VideoLayerCanvas } from './components/video-layer'
import { AmbientGlow, useReducedMotion, useVideoHasFrame } from './components/ambient-glow'
import Chrome from './components/chrome'
import { SubtitleCueOverlay } from './components/cue-overlay'
import { NativeFullscreenSubtitles } from './components/native-fullscreen-subtitles'
import { LabelsProvider, useLabels } from './labels'
import { useSetting, withSettings } from './settings'
import { normalizeKeybinds, setShortcutKeybind } from './shortcuts'
import { LABELS } from '../labels'
import { isAppleWebKit } from '../utils/apple'
import { fonts } from '../utils/fonts'
import { clampSeekStep, DEFAULT_SEEK_STEP } from '../utils/seek-window'
import {
  clampSubtitleBackgroundOpacity,
  clampSubtitleFontScale,
  clampSubtitleOffset,
  clampSubtitlePosition,
  clampSubtitleRenderHeight,
  detectSubtitleFormat,
  isExternalTrackId,
  normalizeSubtitleFontPreset,
  readDroppedSubtitleFiles,
  toExternalTrackId,
} from '../utils/external-subtitles'

/**
 * The source, read a range at a time: the player never downloads the whole file. Both fields travel
 * together, so passing one without the other is a type error.
 *
 * `readsDownload` marks a source each read of which is a download, a file over HTTP, so the volume normalizer
 * analyses the audio playback fetched instead of reading the file again. Without it, and with no
 * `downloadedRanges`, every byte is taken to be readable for free, as a local file's are.
 */
export type MediaPlayerSource =
  | { read: (offset: number, size: number) => Promise<ArrayBuffer>, size: number, readsDownload?: boolean }
  | { read?: undefined, size?: undefined, readsDownload?: undefined }

/**
 * Fullscreen kept by the host page rather than by the player, for a page that fullscreens an element of its own around
 * the player, so that fullscreen outlasts the player in it.
 */
export type HostFullscreen = {
  /** Whether the host shows the player fullscreen: the button shows it, and the `'player'` shortcuts follow it. */
  active: boolean
  /**
   * The viewer pressed fullscreen (the button, `f` or a double click): the host enters or leaves it. Called once per
   * press, during that press's event, so the host's own `requestFullscreen` has the press's activation.
   */
  request: () => void
}

/** One step in episode navigation (previous or next episode) shown next to the play control. */
export type EpisodeStep = {
  /** Custom tooltip and accessible label for this button; falls back to the localized default label. */
  title?: string
  /** Invoked when the viewer clicks this button. */
  request: () => void
}

/** Previous, next, and optional episode list actions shown in the chrome when present. */
export type EpisodeNavigation = {
  previous?: EpisodeStep | null
  next?: EpisodeStep | null
  list?: EpisodeStep | null
}

/** Quick source and subsource switch control shown before subtitles when present. */
export type SourceSwitch = EpisodeStep
export type { Bookmark, BrowseSubtitles }
/** One-shot request to activate external subtitle track `id` whenever `seq` changes. */
export type ExternalSubtitleSelection = { id: string, seq: number }

/** An external subtitle track loaded outside the media container and rendered via `SubtitleRenderer`. */
export type ExternalSubtitleTrack = {
  id: string
  language: string
  label: string
  format: ExternalSubtitleFormat
  content?: string
  bytes?: Uint8Array
  load?: () => Promise<string>
}

/** Shared by both arms: nothing here depends on who owns the media. */
type CommonOptions = {
  /**
   * Serve this player to the document that frames this one, so it can be read and driven from there
   * through `mediaPlayer` (from `@banou/media-player/remote`). `true` serves the framing window and
   * nothing else; an options object narrows the embedder by origin or replaces the transport, and may
   * be written inline, since `id`, `origin` and `channel` are watched by value. A `transport` or
   * `signal` is read when the player is served and changing either needs a remount. Off by default, and a
   * no-op in a document nobody frames.
   */
  expose?: boolean | ExposePlayerOptions
  /**
   * Drawn across the top of the picture, in a layer of its own.
   *
   * That layer cannot see an `overlay` item, so an app that also places something along the top has
   * two elements competing for one band of screen: on a narrow viewport the title ellipsizes against
   * the FULL width and then runs underneath whatever is painted over it. An app in that position
   * should leave this unset and draw the title as part of its own overlay row, where the two can
   * share a flex line and the filename can be the one that gives way.
   */
  title?: string
  autoplay?: boolean

  /**
   * What the viewer chose before, as `onSettingsChange` reported it. Each one wins over the option of the same purpose
   * (`normalizeVolume`, `preferredAudioLanguage` and the like), which is then what the app asks for until the viewer
   * chooses. A later change applies at once, except the volume, which is set when a media starts, and the languages,
   * from the next file.
   */
  settings?: PlayerSettings
  /**
   * The viewer changed a setting: only what changed, for the app to merge into what it saves and passes back in
   * `settings`. The player saves none of these. The options' own callbacks are called as well.
   */
  onSettingsChange?: (change: PlayerSettings) => void

  /**
   * The settings menu's "Autoplay next episode" switch, for a host that plays the next episode itself: the player plays
   * nothing next. Without it, and with no embedder setting it through `expose`, there is no switch. The player keeps the
   * switch's state from here and from the viewer's clicks; nothing is saved, so a host that wants it to stick saves
   * what `onAutoplayNextChange` reports and passes it back. A value an embedder sets wins over this one.
   */
  autoplayNext?: boolean
  /** The viewer flipped the switch, to `autoplayNext`: what a host saves to pass back as `autoplayNext`. */
  onAutoplayNextChange?: (autoplayNext: boolean) => void

  /**
   * The settings menu's sleep timer, for a host that keeps it from one episode to the next: a wall clock time in ms, as
   * `Date.now()` counts, to pause at, `'episode'` to stop at the end of this one, or null while it is off. Without it,
   * and with no embedder setting it through `expose`, there is no timer.
   *
   * Pass the kept value to the next player too. Given a time that has passed, a player does not start its file. With
   * `'episode'` the media ends as ever: read the value on `ended`, and play nothing next.
   */
  sleepTimer?: SleepTimer | null
  /**
   * The viewer chose another, or it is over, which is null: once the time has passed, or once the media that ended
   * with `'episode'` plays again or goes away.
   */
  onSleepTimerChange?: (sleepTimer: SleepTimer | null) => void

  /**
   * Soft ambient lighting sampled from the video around the player and inside letterbox/pillarbox margins.
   * Shown in the Settings menu by default (starting off when omitted) whenever the player has a readable `<video>`
   * element; pass `true` or an options object (`{ enabled, area, spread, fillMode, glow, bars }`) to turn it on or
   * configure it, `false` to keep it off initially, or `null` to hide the setting completely.
   */
  ambientMode?: boolean | AmbientModeOptions | null
  /** The viewer flipped the settings menu's Ambient mode switch, which a host may save and pass back. */
  onAmbientModeChange?: (ambientMode: boolean) => void

  /** Previous and next episode navigation controls shown next to play. An embedder setting them via `expose` wins. */
  episodeNavigation?: EpisodeNavigation
  /** Quick source switch button shown before subtitles. An embedder setting it via `expose` wins. */
  sourceSwitch?: SourceSwitch

  /**
   * Named spans of the timeline, drawn as segments on the seekbar.
   *
   * Common to both arms rather than remote-only, unlike `thumbnails`. A local file is just as likely
   * to declare none (mp4 and webm routinely carry no chapters at all), and a caller often knows
   * chapters the container does not: skip-intro ranges from a metadata API are the usual case. Given
   * here they WIN over whatever the container declared, and they paint on the first frame rather than
   * waiting for the pipeline to boot.
   *
   * Expected in seconds, ordered by start and non-overlapping. They need not cover the duration.
   */
  chapters?: MediaChapter[]

  /**
   * The moments the viewer saved in this media, listed among its chapters and marked on the seek bar. Never in a live
   * stream. The player keeps none of them: it shows what is here, and `onBookmarksChange` asks for every change.
   */
  bookmarks?: Bookmark[]
  /**
   * The viewer saved, renamed or removed a moment: the whole new list, sorted by time, for the app to keep with the media
   * and pass back as `bookmarks`. Without it the viewer can only look at them and go to them.
   */
  onBookmarksChange?: (bookmarks: Bookmark[]) => void

  /**
   * Draw the control bar. Defaults to true.
   *
   * False leaves the picture, the title and the overlay and takes away only the chrome, for a host
   * that has to put its own interactive UI over the media for a while. A source whose sign-in form
   * lives inside its own document is the case this exists for: the form is the thing the viewer has
   * to reach, and a control bar for a media that has not loaded yet sits on top of it and eats the
   * clicks. Hiding it from the host side is not an option, since `setHideUI` is installed by the
   * store's `attach` and does nothing at all until a media arrives.
   */
  controls?: boolean

  /**
   * The language of the player's own labels (the controls, tooltips, menus, skip offers and failures), a BCP 47 tag
   * such as the host page shows (`fr`, `es-MX`, `zh-TW`). The labels are shown in the closest language the player has,
   * the numbers in them written as this tag writes them, and track languages named in it, even when the labels are
   * English (`en-DE` writes `0,5x`). A language's text loads the first time a player shows it, and the labels are
   * English until it has. Without it, or for a language the player does not have, they are English and nothing more is
   * loaded; without it, track languages are named in the browser's.
   */
  language?: string

  /**
   * Where the keyboard shortcuts listen. `'window'`, the default, takes keys from the whole page, which suits a
   * page that is only the player. `'player'` takes a key only when the focus is inside the player (a click on the
   * picture puts it there), or nothing has the focus and the last click or focus was in the player, or the player
   * is fullscreen, so Space and the arrow keys keep scrolling the page and pressing its buttons everywhere else.
   */
  shortcuts?: 'window' | 'player'

  /**
   * Hand fullscreen to the host page: the player then never calls `requestFullscreen`, each press of its fullscreen
   * calls `request` once, and the button and the `'player'` shortcuts follow `active`. Read by value, so it may be
   * written inline. Without it the player fullscreens itself.
   */
  fullscreen?: HostFullscreen

  /**
   * The app's own content over the video: a download readout, a badge, a logo, anything the player
   * itself has no opinion about.
   *
   * Pass one node, or several, and EACH TOP-LEVEL ITEM gets its own layer covering the whole player.
   * That layer is the coordinate space, so an item is placed with ordinary CSS against the picture:
   *
   * ```tsx
   * <MediaPlayer overlay={[
   *   <div key="stats" css={css`position: absolute; top: 0; right: 0;`}>82 peers</div>,
   *   <div key="badge" css={css`position: absolute; inset: auto auto 0 0;`}>4K</div>,
   * ]} />
   * ```
   *
   * A fragment works the same way. Items never share a containing block, so one item's CSS cannot
   * move another, and each keeps its own DOM as the list changes.
   *
   * Items fade with the rest of the chrome, so a running counter does not sit over the picture once
   * the controls have hidden themselves. A layer takes no pointer events, so a click still reaches
   * the video and toggles playback; content that needs a pointer (a tooltip anchor, a button) sets
   * `pointer-events: auto` on itself. `children` land next to the media instead, below the chrome.
   *
   * Both go along into a Document Picture-in-Picture window, where a rule that reaches them through
   * the page's own ancestors of the player no longer applies.
   */
  overlay?: ReactNode

  /**
   * Where the viewer is heading, as a 0..1 fraction, for a source that fetches on demand.
   *
   * Throttled, and deliberately: the chrome moves the element on every pointermove, so a drag
   * across the bar is dozens of positions a second, and a consumer that reprioritises its download
   * window on each one never finishes anything it starts. This fires on the leading edge, so a
   * single seek moves the window at once, and again on the trailing edge, so the position the drag
   * ended on is the one that sticks. It is a heading, not an event log.
   */
  onSeek?: (fraction: number) => void
  onPlaybackError?: (error: unknown) => void

  /**
   * The viewer picked an audio track in the settings menu, named by its language as the file or the source names it:
   * its tag (`jpn`, `en-US`), else its title or label (`Japanese`). What an app saves to pass back as
   * `preferredAudioLanguage`; the player saves nothing. A track that names no language reports nothing, and on a media
   * the player does not own the report waits for the source's switch to succeed.
   */
  onPreferredAudioLanguageChange?: (language: string) => void
  /**
   * As `onPreferredAudioLanguageChange`, for the subtitles menu, with null for subtitles turned off. A track that names
   * no language reports only when it turns subtitles on, by its title or label (else `und`), so the next media starts
   * with them on too. `byApp` is set for a track the app selected, which `onSettingsChange` does not report.
   */
  onPreferredSubtitleLanguageChange?: (language: string | null, byApp?: boolean) => void
  /**
   * True when the viewer picked subtitles in the language the audio plays in: what an app saves to pass back as
   * `alwaysShowSubtitles`, so the next media in it starts with them on too.
   */
  onAlwaysShowSubtitlesChange?: (always: boolean, byApp?: boolean) => void
  /**
   * Sidecar subtitle tracks offered in the CC menu (`SubtitleRenderer` locally, DOM cue overlay
   * remotely). An embedder setting tracks via `expose` wins while connected.
   */
  externalSubtitles?: ExternalSubtitleTrack[]
  /** Action inside the subtitles menu to find more subtitles; keeps CC visible even with 0 tracks. */
  browseSubtitles?: BrowseSubtitles
  /** One-shot activation request for an external subtitle track by raw `id`, triggered each time `seq` increments. */
  externalSubtitleSelection?: ExternalSubtitleSelection
  /** Invoked when the viewer drops supported subtitle files onto the player. */
  onExternalSubtitleDrop?: (tracks: ExternalSubtitleTrack[]) => void
  /**
   * The source's own storyboard, for the seekbar's hover previews.
   *
   * Required for a media the player does not own, which has no bytes to generate from. On the local
   * arm it replaces generation: no thumbnail worker starts and nothing is read for previews.
   */
  thumbnails?: ExternalThumbnails
  /** One-shot request to dismiss any open player menus whenever this value changes. */
  menuBlurSeq?: number
  /** Custom handler for frame screenshots; defaults to downloading a PNG file when omitted. */
  onSnapshot?: (blob: Blob, filename: string) => void
  /** Pause automatically when the tab loses visibility and resume on return. Defaults to false. */
  pauseOnHidden?: boolean
  onPauseOnHiddenChange?: (pauseOnHidden: boolean) => void
  /** Request picture-in-picture when the tab loses visibility during playback. Defaults to false. */
  autoPictureInPicture?: boolean
  onAutoPictureInPictureChange?: (autoPictureInPicture: boolean) => void
  /** Hold a Screen Wake Lock while playing in a visible document or PiP window. Defaults to true. */
  wakeLock?: boolean
  /** Seek step duration in seconds (1 to 50) shared by arrow keys, double-tap seek, and Shift+scroll. */
  seekStep?: number
  onSeekStepChange?: (seekStep: number) => void
  /** Enables scroll-wheel volume and Shift+scroll seek over the video area. Defaults to true. */
  wheelControls?: boolean
  /** Custom keyboard shortcut overrides keyed by shortcut id. */
  keybinds?: Record<string, string[]>
  onKeybindsChange?: (keybinds: Record<string, string[]>) => void
  /** Optional episode drawer trigger button shown in the control bar when provided. */
  episodeDrawer?: EpisodeStep | null
  /** Hide non-essential chrome during playback. */
  minimalUi?: boolean
  onMinimalUiChange?: (minimalUi: boolean) => void
}

/**
 * Bytes in: the player owns the `<video>`, and libav feeds it a fragment at a time.
 */
export type MediaPlayerLocalOptions =
  & CommonOptions
  & MediaPlayerSource
  & {
    /**
     * An optional canvas over the local video, below subtitles and controls. Its callback receives remuxed output
     * without fetching the source again. Keep the factory stable across renders to keep the same layer.
     */
    videoLayer?: VideoLayer | SwitchableLayer
    /**
     * Where libav's wasm is served from. BOTH `libav.wasm` and `libav-jspi.wasm` have to be there:
     * libav-wasm picks between them on `WebAssembly.Suspending`, so serving one fails only on the
     * browsers that pick the other.
     */
    publicPath: string
    libavWorkerUrl: string
    jassubWorkerUrl: string
    /** jassub's SIMD build, `jassub-worker-modern.wasm`. */
    jassubWasmUrl: string
    /** `jassub-worker-modern.js`, the script that runs `jassubWasmUrl`, from the same jassub version. */
    jassubWasmWorkerUrl: string
    /**
     * jassub's non-SIMD build, `jassub-worker.wasm`, for browsers without relaxed SIMD and for devices
     * reporting 2 GB of memory or less.
     */
    jassubLegacyWasmUrl?: string
    /** `jassub-worker.js`, the script that runs `jassubLegacyWasmUrl`. Pass both or neither. */
    jassubLegacyWasmWorkerUrl?: string
    /** Fallback face for `liberation sans`, used when a subtitle track names a font the file does not carry. */
    defaultFontUrl?: string
    /** `@banou/media-player/noto-sans-jp.otf`, the face for CJK text, fetched once the selected track shows some. */
    cjkFontUrl?: string
    /** Prefer native MSE by default, or force a video decoding path. */
    videoDecode?: 'auto' | 'passthrough' | 'software'
    bufferSize?: number
    /**
     * How many seconds to load ahead of the playhead, 30 by default. More than 30 are loaded only as long as they are less
     * than 100 MB, since a browser refuses to hold much more.
     */
    loadAhead?: number
    /**
     * How long a seek waits for its own data before the playhead moves anyway, in ms. Default 500.
     *
     * Seeking into a hole is what wedges firefox's decoder, so the pipeline is asked for the target
     * first. This is the ceiling on that wait, since a read over a torrent has none of its own. Set
     * it to 0 to seek immediately and rely on the recovery instead.
     */
    seekPrepareBudgetMs?: number

    /** Byte spans available, painted on the seekbar and informing the thumbnail generator. */
    downloadedRanges?: DownloadedRange[]

    /**
     * Reader for the thumbnail engine and the volume normalizer's analysis, when it should differ from playback's.
     *
     * They are the same by default so generation shares playback's fetch order. A consumer whose
     * reads are not free wants them apart: a torrent hands this a non-prioritising, fail-fast reader
     * so generating previews cannot steal download order from the bytes playback is blocked on. The
     * analysis asks it only for bytes inside `downloadedRanges`, with none given for the whole file, and for
     * nothing when the source `readsDownload`.
     *
     * After a jump in a Matroska file the thumbnail engine also reads the ten seconds before it, for the subtitle
     * line that is still on: such a file has a line only where it begins.
     */
    thumbnailRead?: (offset: number, size: number) => Promise<ArrayBuffer>
    /**
     * Off entirely, and with them the lines that began before a jump in a Matroska file. A second wasm worker during
     * pipeline boot is worth avoiding on a slow source.
     */
    thumbnailsEnabled?: boolean

    /**
     * Where this package's `volume-normalizer-worklet.js` is served, a plain script to copy or import as a url
     * (`@banou/media-player/volume-normalizer-worklet.js?no-inline&url` with vite). Without it the settings menu
     * offers no volume normalizer and no sound presets.
     *
     * A url and not a blob, because a page whose CSP says `script-src 'self'` refuses a worklet module from a
     * `blob:` or `data:` url, and `build.lib` inlines an asset as `data:` unless told otherwise.
     */
    normalizerWorkletUrl?: string
    /**
     * The settings menu's "Normalize volume" switch: keeps the file's normal level and turns down what goes well
     * over it, a loud burst before it starts. On by default; pass false for off. The player keeps the switch's
     * state from here and from the viewer's clicks; nothing is saved, so an app that wants it to stick saves what
     * `onNormalizeVolumeChange` reports and passes it back.
     *
     * While it is on the file is read a second time, in a worker, as far as `downloadedRanges` allows, to find the
     * loud parts ahead of the playhead; a source that `readsDownload` is not read again, and its loud parts are found
     * in what playback fetched. The sound plays 10 ms behind its input, on or off, once routed.
     *
     * The first time it is on, the element is routed through Web Audio for the rest of its life (off then
     * bypasses). If autoplay rules hold the audio back, that waits for the page's next click, tap or key press, and
     * the video plays as before meanwhile. Where the engine refuses the routing (WebKit), it does so when routing
     * would happen, once the switch is on and the context runs: the switch reads Unavailable from then on, and
     * the element is never routed.
     */
    normalizeVolume?: boolean
    /** The viewer flipped the switch, to `normalizeVolume`: what an app saves to pass back as `normalizeVolume`. */
    onNormalizeVolumeChange?: (normalizeVolume: boolean) => void

    /**
     * The language a file starts its audio in, as `onPreferredAudioLanguageChange` reported it or as any tag or name
     * (`ja`, `jpn`, `Japanese`). Only a full track counts, never a commentary or an audio description, and a file with
     * none plays its original. A track the viewer picks wins for that file. Read when a file starts, so a change applies from the next one.
     */
    preferredAudioLanguage?: string
    /**
     * As `preferredAudioLanguage`, for subtitles, where signs and songs or forced tracks count as partial and a file
     * with none starts on its default: the full track it marks as that, else its first full one. null starts every file
     * with subtitles off, and a preference that names no language starts on the track titled as it is, else on the
     * file's default, else on an external track that names none either, unless there are several of different names.
     */
    preferredSubtitleLanguage?: string | null
    /**
     * The language the media was made in, as its source knows it (`ja` for anime): a file with no full track in
     * `preferredAudioLanguage` plays its full track in this one, else its default, the track it marks as that or its
     * first. Read as the preferences are.
     */
    originalLanguage?: string
    /**
     * False starts a file with subtitles off when its audio plays in `preferredSubtitleLanguage`, as it does when the
     * viewer's own language is both. True, the default, starts them as `preferredSubtitleLanguage` says.
     */
    alwaysShowSubtitles?: boolean
  }

/**
 * A media the caller owns and the player only drives.
 *
 * No bytes, so no libav, no MediaSource and no thumbnail generation. For a source whose video lives
 * in a document this one cannot reach into, which is also the only arrangement under which its DRM
 * works: the key session belongs to whoever owns the element.
 */
export type MediaPlayerRemoteOptions =
  & CommonOptions
  & {
    /**
     * Null means the media has not been found yet: the chrome renders and attaches when it arrives.
     *
     * A source usually has to mount its own document before it can hand over an element, and that
     * document is passed as `children`, so it can only exist once this component has rendered. The
     * key is still REQUIRED even when the value is null, because its presence is what selects this
     * arm: omitting it falls through to the local arm, which draws an idle `<video>` over whatever
     * the children put there.
     */
    media: PlayerMedia | null
    read?: never
    size?: never

    /** The source renders these; the player draws the menu and reports the pick. */
    subtitles?: DelegatedTracks
    audioTracks?: DelegatedTracks
    /**
     * The source's own quality choices, as a row of the settings menu that shows the selected one.
     * Offered only with two or more rows to choose between; `offLabel` names a row with no quality
     * picked, such as an automatic one, whose id is null.
     */
    quality?: DelegatedTracks
    /**
     * Offer picture in picture, entered by the host from inside the media's own document. Off by
     * default, and then there is no control at all. See `PassThroughPictureInPicture` for what the
     * host takes on by passing it. Read by value, so it may be written inline.
     */
    pictureInPicture?: PassThroughPictureInPicture
    /**
     * Steps the media one frame back (-1) or forward (1), made by the host inside the media's own
     * document, where its frames can be seen; pausing first is the host's. Used only for a media
     * without `requestVideoFrameCallback`, as one in another document is: a media with it is stepped
     * by the player, and without either `<` and `>` do nothing. One press before the promise settles
     * waits for it and the rest are dropped, so a held key steps as fast as the host lands them, and
     * a rejection is logged. Read by value, so it may be written inline.
     */
    stepFrame?: (direction: 1 | -1) => Promise<void>
  }

export type MediaPlayerOptions = MediaPlayerLocalOptions | MediaPlayerRemoteOptions

type ResolvedAmbientConfig = {
  configured: boolean
  enabled: boolean
  mounted: boolean
  area: AmbientArea
  spread: number
  fillMode: AmbientFillMode
  glow: boolean
  bars: boolean
  setEnabled: (enabled: boolean) => void
}

const asVideoElement = (media: PlayerMedia | null): HTMLVideoElement | null => {
  if (!media || typeof media !== 'object') return null
  const doc = (media as { ownerDocument?: Document | null }).ownerDocument
  const VideoCtor = doc?.defaultView?.HTMLVideoElement
    ?? (typeof HTMLVideoElement !== 'undefined' ? HTMLVideoElement : undefined)
  return VideoCtor && media instanceof VideoCtor ? media : null
}

const PlayerRoot = ({
  options,
  stage,
  ambient,
  ambientEnabled,
  ambientSeamless,
  ambientHasFrame,
  ambientReducedMotion,
  onAmbientVideo,
  onHostFullscreenActive,
  children,
}: {
  options: MediaPlayerOptions
  stage: HTMLElement
  ambient: ResolvedAmbientConfig
  ambientEnabled: boolean
  ambientSeamless: boolean
  ambientHasFrame: boolean
  ambientReducedMotion: boolean
  onAmbientVideo: (video: HTMLVideoElement | null) => void
  onHostFullscreenActive: (active: boolean | null) => void
  children?: ReactNode
}) => {
  // Narrowed on the field that carries the difference: a remote arm brings its own media and, by
  // construction, no bytes. Both halves stay null-safe so the engine hooks below can be called
  // unconditionally, which they have to be.
  const remote = 'media' in options ? options : null
  const local = remote ? null : options as MediaPlayerLocalOptions
  // `title` is common to both arms, so it is read off `options`. Everything else here belongs to the
  // local arm and is absent when the media is remote.
  const { title, chapters, thumbnails: externalThumbnails } = options
  const {
    size, downloadedRanges, publicPath, libavWorkerUrl, read, thumbnailRead, thumbnailsEnabled, readsDownload,
  } = local ?? ({} as Partial<MediaPlayerLocalOptions>)

  const setMedia = useMediaAttach()
  // Mandatory, not an optimisation: without it requestFullscreen falls through to the bare <video>
  // and leaves the whole chrome outside the fullscreen layer.
  const setContainer = useContainerAttach()

  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  const [subtitleLayer, setSubtitleLayer] = useState<HTMLDivElement | null>(null)
  // React lets go of a ref in a player that it only hides too, and without its layer the film would start over
  const keepSubtitleLayer = useCallback((element: HTMLDivElement | null) => { if (element) setSubtitleLayer(element) }, [])
  const player = usePlayer()
  const { format } = useLabels()
  const layerCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(toastTimerRef.current), [])
  const [droppedSubtitles, setDroppedSubtitles] = useState<ExternalSubtitleTrack[]>([])
  const [subtitleOffset, setSubtitleOffset] = useState(0)
  const [simpleMode, setSimpleMode] = useSetting(options, 'simpleSubtitles', false)
  const [subtitleRenderHeight, setSubtitleRenderHeight] = useSetting(options, 'subtitleRenderHeight', 0, clampSubtitleRenderHeight)
  const [subtitleFontPreset, setSubtitleFontPreset] = useSetting(options, 'subtitleFont', 'none', normalizeSubtitleFontPreset)
  const [fontScale, setFontScale] = useSetting(options, 'subtitleSize', 1, clampSubtitleFontScale)
  const [backgroundOpacity, setBackgroundOpacity] = useSetting(options, 'subtitleBackground', 0.75, clampSubtitleBackgroundOpacity)
  const [subtitlePosition, setSubtitlePosition] = useSetting(options, 'subtitlePosition', null, (at) => at && clampSubtitlePosition(at))
  const seekStepProp = options.seekStep === undefined ? undefined : clampSeekStep(options.seekStep)
  const [seekStep, setSeekStepState] = useState(() => seekStepProp ?? DEFAULT_SEEK_STEP)
  useEffect(() => { setSeekStepState(seekStepProp ?? DEFAULT_SEEK_STEP) }, [seekStepProp])
  const keybindsProp = options.keybinds === undefined ? undefined : normalizeKeybinds(options.keybinds)
  const keybindsPropKey = keybindsProp === undefined ? undefined : JSON.stringify(keybindsProp)
  const [keybinds, setKeybindsState] = useState<Record<string, string[]>>(() => keybindsProp ?? {})
  useEffect(() => {
    setKeybindsState(keybindsPropKey === undefined ? {} : JSON.parse(keybindsPropKey) as Record<string, string[]>)
  }, [keybindsPropKey])
  const [minimalUi, setMinimalUiState] = useState(() => options.minimalUi ?? false)
  useEffect(() => { setMinimalUiState(options.minimalUi ?? false) }, [options.minimalUi])
  const [statsVisible, setStatsVisible] = useState(false)
  const toggleStats = useCallback(() => setStatsVisible((prev) => !prev), [])
  const handleSetMinimalUi = useCallback((on: boolean) => {
    setMinimalUiState(on)
    latestOptions.current.onMinimalUiChange?.(on)
  }, [])
  const setKeybind = useCallback((id: string, index: number, key: string) => {
    const next = setShortcutKeybind(keybindsRef.current, id, index, key)
    setKeybindsState(next)
    latestOptions.current.onKeybindsChange?.(next)
  }, [])
  const resetKeybinds = useCallback(() => {
    setKeybindsState({})
    latestOptions.current.onKeybindsChange?.({})
  }, [])
  const keybindsRef = useRef(keybinds)
  keybindsRef.current = keybinds
  const [localSimpleCues, setLocalSimpleCues] = useState<SubtitleCue[]>([])
  const [textOnlyTrack, setTextOnlyTrack] = useState(false)
  const pendingExternalSelectRef = useRef<{ id: string, byApp?: boolean } | null>(null)
  const lastExternalSelectSeqRef = useRef<number | undefined>(undefined)
  const staleTracksRef = useRef<readonly TrackChoice[] | null>(null)
  const flushingExternalSelectRef = useRef(false)
  const onSelectExternalSubtitleRef = useRef<(trackId: string) => void>(() => {})
  const lastMenuBlurSeqRef = useRef(options.menuBlurSeq)
  const onBlurMenusRef = useRef<() => void>(() => {})
  onBlurMenusRef.current = () => player.blurMenus()
  useEffect(() => {
    if (options.menuBlurSeq === undefined || lastMenuBlurSeqRef.current === options.menuBlurSeq) return
    lastMenuBlurSeqRef.current = options.menuBlurSeq
    player.blurMenus()
  }, [options.menuBlurSeq, player])
  const mediaIdentity = remote ? remote.media : size
  const prevMediaIdentityRef = useRef(mediaIdentity)
  useEffect(() => {
    if (prevMediaIdentityRef.current === mediaIdentity) return
    prevMediaIdentityRef.current = mediaIdentity
    pendingExternalSelectRef.current = null
    staleTracksRef.current = player.subtitleTracks
    setDroppedSubtitles([])
    setSubtitleOffset(0)
    setLocalSimpleCues([])
  }, [mediaIdentity])
  // The timing belongs to one track, except that the file's own share its clock. Off is no track.
  const selectedSubtitle = usePlayer((state) => state.selectedSubtitleTrack)
  const timedSubtitleRef = useRef(selectedSubtitle)
  useEffect(() => {
    if (selectedSubtitle === undefined || selectedSubtitle === timedSubtitleRef.current) return
    if ([selectedSubtitle, timedSubtitleRef.current].some(isExternalTrackId)) setSubtitleOffset(0)
    timedSubtitleRef.current = selectedSubtitle
  }, [selectedSubtitle])

  // Attaching is not optional in either arm: the store installs `setSourceState` in `attach`, and
  // video.js only runs attach once media is non-null, so skipping it would leave every write below a
  // permanent no-op.
  const media = remote?.media ?? video
  useEffect(() => { setMedia?.(media); return () => setMedia?.(null) }, [media, setMedia])
  // Once per media, as it starts: a value that changes later comes from another tab or device.
  const latestOptions = useRef(options)
  latestOptions.current = options
  useEffect(() => {
    const { volume, muted } = latestOptions.current.settings ?? {}
    if (!media) return
    if (volume !== undefined) media.volume = Math.max(0, Math.min(1, volume))
    if (muted !== undefined) media.muted = muted
  }, [media])
  useFrameStep(media, remote?.stepFrame)

  const ambientVideo = asVideoElement(media)
  useEffect(() => {
    onAmbientVideo(ambientVideo)
    return () => onAmbientVideo(null)
  }, [ambientVideo, onAmbientVideo])

  // Served after it is attached, and re-served when the media changes: what an embedder drives is
  // whatever this player drives at the time. Keyed on the option's `origin` and `channel`, not on the
  // object: an inline `expose={{ origin }}` is a new object on every render, and re-serving on each
  // would tell the embedder the media was swapped several times a second. `transport` and `signal`
  // are read at serve time and a change to either needs a remount, which the prop's doc says.
  //
  // `id` is watched: a prop whose id changes has to be re-served under the new one, or the document
  // keeps announcing under the old id and an embedder asking for the new one waits for ever.
  //
  // Imported lazily, so `osra` is a dependency of `@banou/media-player/remote` and not of every app
  // that renders a player without ever exposing one.
  // by value, since a caller's inline `chapters` is a new array on every render
  const playerChapters = usePlayer((state) => state.chapters)
  const chaptersKey = JSON.stringify(playerChapters)
  const {
    endingOffered,
    autoplayNext,
    setAutoplayNext,
    sleepTimer,
    setSleepTimer,
    fullscreen,
    episodeNavigation,
    sourceSwitch,
    browseSubtitles,
    remoteExternalSubtitles,
    embedderSubtitlesRevision,
  } = useServedPlayer({
    expose: options.expose,
    media,
    playerChapters,
    chaptersKey,
    autoplayNextProp: options.autoplayNext,
    sleepTimerProp: options.sleepTimer,
    controlsVisible: !usePlayer((state) => state.hideUI),
    fullscreen: options.fullscreen,
    episodeNavigation: options.episodeNavigation,
    sourceSwitch: options.sourceSwitch,
    browseSubtitles: options.browseSubtitles,
    onSelectExternalSubtitleRef,
    onBlurMenusRef,
  })
  const onAutoplayNextChange = useRef(options.onAutoplayNextChange)
  onAutoplayNextChange.current = options.onAutoplayNextChange
  const changeSleepTimer = useCallback((value: SleepTimer | null) => {
    setSleepTimer(value)
    latestOptions.current.onSleepTimerChange?.(value)
  }, [setSleepTimer])

  const baseExternal = remoteExternalSubtitles ?? options.externalSubtitles
  const allExternalSubtitles = useMemo(() => {
    if (!baseExternal?.length) {
      return droppedSubtitles.length
        ? droppedSubtitles
        : (baseExternal !== undefined ? [] : undefined)
    }
    return droppedSubtitles.length ? [...baseExternal, ...droppedSubtitles] : baseExternal
  }, [baseExternal, droppedSubtitles])

  const playbackOptions = useMemo(() => {
    if (!local) return null
    return allExternalSubtitles !== undefined
      ? { ...local, externalSubtitles: allExternalSubtitles }
      : local
  }, [local, allExternalSubtitles])

  // the renderer draws a track as its file has it, so plain ones are page text once the viewer has set a look
  const plainLook = fontScale !== 1 || backgroundOpacity !== 0.75 || !!subtitlePosition
  const behindWindow = useBehindWindow()
  const subtitleControls = useMemo(
    () => ({
      offset: subtitleOffset,
      simpleMode: simpleMode || behindWindow || (plainLook && 'plain' as const),
      maxRenderHeight: subtitleRenderHeight,
      dialogueFont: subtitleFontPreset,
      onSimpleCues: (cues: SubtitleCue[], textOnly: boolean) => {
        setLocalSimpleCues(cues)
        setTextOnlyTrack(textOnly)
      },
      onSubtitleSelect: () => {
        if (!flushingExternalSelectRef.current) pendingExternalSelectRef.current = null
      },
    }),
    [subtitleOffset, simpleMode, behindWindow, plainLook, subtitleRenderHeight, subtitleFontPreset],
  )

  // A new decoding mode can change the initialization segment from video to audio only.
  const option = local?.videoLayer
  const replay = typeof option === 'object' && option.available ? 32 * 1024 * 1024 : 0
  const tap = useMemo(() => createPlaybackTap(replay), [size, local?.videoDecode, replay])

  // Each of these no-ops on null inputs, which is what a remote arm supplies: it renders no <video>,
  // so there is nothing for them to attach to and nothing to guard at the call site.
  const { relayoutSubtitles, softwareVideo, fileTurn } = usePlayback(
    video,
    subtitleLayer,
    playbackOptions,
    tap,
    embedderSubtitlesRevision,
    subtitleControls,
  )
  // after playback, which remembers a pause that comes before its file has loaded
  useSleepTimer(media, sleepTimer, () => changeSleepTimer(null))

  const hdr = usePlayer((state) => state.details?.hdr)
  const layer = useVideoLayer(options, !softwareVideo && local?.videoDecode !== 'software', hdr)
  const normalizeVolumeProp = local?.normalizeVolume ?? true
  const [normalizeVolume, setNormalizeVolume] = useState(normalizeVolumeProp)
  useEffect(() => { setNormalizeVolume(normalizeVolumeProp) }, [normalizeVolumeProp])
  const onNormalizeVolumeChange = useRef(local?.onNormalizeVolumeChange)
  onNormalizeVolumeChange.current = local?.onNormalizeVolumeChange
  const [soundPreset, setSoundPreset] = useSetting(options, 'soundPreset', null, (preset) => SOUND_PRESETS.find((known) => known === preset) ?? null)
  const normalizerWorkletUrl = local?.normalizerWorkletUrl
  // the background reader, through a ref: a streaming consumer passes a fresh closure several times a second
  const analysisRead = useRef(thumbnailRead ?? read)
  analysisRead.current = thumbnailRead ?? read
  const playingAudio = usePlayer((state) => state.selectedAudioTrack)
  const hasRead = !!read
  // A separate passthrough analysis would reject the same unsupported
  // video, and a second software decoder would need its own video drain.
  const followPlayback = readsDownload || softwareVideo
  const normalizerSource = useMemo(
    () => hasRead && size && publicPath && libavWorkerUrl && typeof playingAudio === 'number' && playingAudio >= 0
      ? followPlayback
        ? { tap, audioStreamIndex: playingAudio }
        : {
          read: (offset: number, length: number) => analysisRead.current!(offset, length),
          length: size,
          publicPath,
          libavWorkerUrl,
          audioStreamIndex: playingAudio,
          tap,
        }
      : undefined,
    [hasRead, size, publicPath, libavWorkerUrl, playingAudio, followPlayback, tap],
  )
  const normalizerRanges = useMemo(
    () => downloadedRanges?.map(({ startByteOffset, endByteOffset }) => [startByteOffset, endByteOffset] as [number, number]),
    // a streaming consumer changes the array identity every tick, so compare contents
    [downloadedRanges?.map(({ startByteOffset, endByteOffset }) => `${startByteOffset}-${endByteOffset}`).join(',')],
  )
  const { available: routable, routed } = useVolumeNormalizer(
    video, normalizerWorkletUrl, normalizeVolume, soundPreset, normalizerSource, normalizerRanges,
  )
  const hasNormalizer = !!normalizerWorkletUrl && typeof AudioWorkletNode === 'function'
  const volumeNormalizer = useMemo<VolumeNormalizerControl | null>(
    () => hasNormalizer
      ? {
        enabled: normalizeVolume,
        available: routable,
        setEnabled: (enabled) => {
          setNormalizeVolume(enabled)
          onNormalizeVolumeChange.current?.(enabled)
        },
      }
      : null,
    [hasNormalizer, normalizeVolume, routable],
  )
  const hasSoundPresets = hasNormalizer && routable && !isAppleWebKit()
  const soundPresets = useMemo<SoundPresetsControl | null>(
    () => hasSoundPresets ? { chosen: soundPreset, choose: setSoundPreset } : null,
    [hasSoundPresets, soundPreset, setSoundPreset],
  )

  // The film goes first, on a slow line and at a server that answers one request at a time. Once it is open the
  // previews stay, also while it is opened again for another audio track.
  const ready = usePlayer((state) => state.ready)
  const [openedSize, setOpenedSize] = useState<number>()
  useEffect(() => { if (player.state.ready) setOpenedSize(size) }, [ready, size])

  const { thumbnails: generatedThumbnails, requestThumbnail } = useSeekThumbnails({
    publicPath,
    workerUrl: libavWorkerUrl,
    length: thumbnailsEnabled === false || externalThumbnails || openedSize !== size ? undefined : size,
    read: thumbnailRead ?? read,
    downloadedRanges,
    readsDownload,
    filling: () => !!video && isFilling(video),
    lines: () => video ? wantedLinesOf(video) : undefined,
  })
  const thumbnails = externalThumbnails?.all ?? generatedThumbnails
  // `ambientVideo` is null in a window of the player's own, whose `HTMLVideoElement` the player's video is not an instance
  // of, and may be a frame's, which the player's styles do not reach
  const ownVideo = video ?? (ambientVideo?.ownerDocument === stage.ownerDocument ? ambientVideo : null)
  const {
    toggle: togglePictureInPicture,
    mode: pictureInPictureMode,
    burnedIn: burnedInSubtitles,
    window: pictureInPictureWindow,
    // Safari's window takes the video itself, so it works for one of the page as well
  } = usePictureInPicture(isAppleWebKit() ? ownVideo : video, subtitleLayer, remote ? undefined : stage)
  const inPictureInPictureWindow = !!pictureInPictureWindow
  useVisibilityPlayback({
    media,
    player,
    pauseOnHidden: options.pauseOnHidden ?? false,
    autoPictureInPicture: options.autoPictureInPicture ?? false,
    inWindow: inPictureInPictureWindow,
    togglePictureInPicture,
  })
  useWakeLock(media, options.wakeLock !== false && !softwareVideo, inPictureInPictureWindow)
  const playerWindow = pictureInPictureWindow ?? stage.ownerDocument.defaultView
  const picture = usePicture(ownVideo, mediaIdentity, playerWindow, video ? fileTurn : 0)
  // not in its own window, whose page, where the browser would ask, may be hidden
  const soundOutput = useSoundOutput(media, !inPictureInPictureWindow && (!routed || canSwitchRouted()))

  // jassub sizes its canvas from a ResizeObserver of the page's, which does not run while the page is hidden, as it
  // mostly is while the player is in its own window
  useEffect(() => {
    relayoutSubtitles()
    if (!pictureInPictureWindow) return
    pictureInPictureWindow.addEventListener('resize', relayoutSubtitles)
    return () => pictureInPictureWindow.removeEventListener('resize', relayoutSubtitles)
  }, [pictureInPictureWindow, relayoutSubtitles])
  const passThroughPictureInPicture = usePassThroughPictureInPicture(
    remote?.media ?? null,
    remote?.pictureInPicture,
  )

  // Subscribed rather than read off the store, because it is a no-op until the media element
  // attaches: when attach swaps in the real setter the identity changes and these publish again.
  const setSourceState = usePlayer((state) => state.setSourceState)

  /*
   * Read here because this is the only place both arms are in scope: a local source is bytes, and a
   * remote one is an element somebody else owns. `size` alone cannot answer it, since the remote arm
   * legitimately has none, and the chrome would then treat every remote player as having no media.
   */
  const hasMedia = remote ? !!remote.media : size !== undefined

  useEffect(() => {
    setSourceState({ title, size, downloadedRanges, hasMedia })
  }, [setSourceState, title, size, downloadedRanges, hasMedia])

  const thumbnailAt = externalThumbnails?.at
  useEffect(() => {
    setSourceState({
      thumbnails,
      thumbnailAt,
      requestThumbnail,
      togglePictureInPicture,
      pictureInPictureMode,
      burnedInSubtitles,
      inPictureInPictureWindow,
    })
  }, [
    setSourceState, thumbnails, thumbnailAt, requestThumbnail, togglePictureInPicture, pictureInPictureMode,
    burnedInSubtitles, inPictureInPictureWindow,
  ])

  // All that is known of a media somebody else plays is the size of its picture, and that only from some.
  const remoteMedia = remote?.media
  useEffect(() => {
    if (remoteMedia === undefined) return
    const publish = () => {
      const { width, height } = videoSize(remoteMedia ?? {})
      setSourceState({ details: width && height ? { width, height } : null })
    }
    publish()
    remoteMedia?.addEventListener('resize', publish)
    remoteMedia?.addEventListener('emptied', publish)
    return () => {
      remoteMedia?.removeEventListener('resize', publish)
      remoteMedia?.removeEventListener('emptied', publish)
    }
  }, [setSourceState, remoteMedia])

  useEffect(() => {
    setSourceState({ keepSettings: (change) => latestOptions.current.onSettingsChange?.(change) })
  }, [setSourceState])

  useEffect(() => {
    setSourceState({ volumeNormalizer, soundPresets, soundOutput })
  }, [setSourceState, volumeNormalizer, soundPresets, soundOutput])

  useEffect(() => {
    setSourceState({
      autoplayNext: autoplayNext === undefined ? null : {
        enabled: autoplayNext,
        setEnabled: (enabled) => {
          setAutoplayNext(enabled)
          onAutoplayNextChange.current?.(enabled)
        },
      },
    })
  }, [setSourceState, autoplayNext])

  useEffect(() => {
    setSourceState({ sleepTimer: sleepTimer === undefined ? null : { value: sleepTimer, setValue: changeSleepTimer } })
  }, [setSourceState, sleepTimer, changeSleepTimer])

  useEffect(() => {
    setSourceState({
      ambientMode: ambient.configured && ambientVideo !== null
        ? { enabled: ambient.enabled, setEnabled: ambient.setEnabled }
        : null,
    })
  }, [setSourceState, ambient.configured, ambientVideo, ambient.enabled, ambient.setEnabled])

  useEffect(() => {
    setSourceState({ picture })
  }, [setSourceState, picture])

  const hasSelectedSubtitle = selectedSubtitle !== undefined
  const setLayerCanvas = useCallback((canvas: HTMLCanvasElement | null) => { layerCanvasRef.current = canvas }, [])
  useEffect(() => {
    if (!ownVideo) {
      setSourceState({ snapshot: null })
      return
    }
    const targetVideo = ownVideo
    setSourceState({
      snapshot: {
        hasSubtitles: hasSelectedSubtitle,
        capture: async (includeSubtitles = false) => {
          const blob = await captureSnapshot({
            video: targetVideo,
            layerCanvas: layerCanvasRef.current,
            subtitleContainer: subtitleLayer,
            includeSubtitles,
          })
          const filename = snapshotFilename(latestOptions.current.title, targetVideo.currentTime)
          const handler = latestOptions.current.onSnapshot
          if (handler) handler(blob, filename)
          else downloadSnapshot(blob, filename)
          setSourceState({ statusToast: format(LABELS.screenshotSaved) })
          clearTimeout(toastTimerRef.current)
          toastTimerRef.current = setTimeout(() => setSourceState({ statusToast: null }), 1800)
        },
      },
    })
  }, [setSourceState, ownVideo, subtitleLayer, hasSelectedSubtitle, format])

  // its own effect: it changes on every hover of the control, and nothing else here does
  useEffect(() => {
    setSourceState({ passThroughPictureInPicture })
  }, [setSourceState, passThroughPictureInPicture])

  useEffect(() => {
    setSourceState({ browseSubtitles: browseSubtitles ?? null })
  }, [setSourceState, browseSubtitles])

  const { externalCues } = useRemoteTracks({
    remote,
    allExternalSubtitles,
    embedderSubtitlesRevision,
    options,
    setSourceState,
    onSubtitleSelect: () => {
      if (!flushingExternalSelectRef.current) pendingExternalSelectRef.current = null
    },
  })

  /*
   * Guarded, and its own effect, for the reason the ones above are.
   *
   * Folded into the effect that publishes `title` and `size` it would write `chapters: undefined`
   * every time one of those changed, erasing the list libav had already found. The other half of the
   * precedence lives at the engine's publish site, which prefers this prop when it has one: between
   * them the two writers land on the same value whichever runs last.
   */
  useEffect(() => {
    // no file has any for a media of the app's
    if (chapters || remote) setSourceState({ chapters: chapters ?? [] })
  }, [setSourceState, chapters, !!remote])

  const { bookmarks } = options
  const keepsBookmarks = !!options.onBookmarksChange
  const isLive = usePlayer((state) => state.isLive)
  useEffect(() => {
    const byTime = (moments: readonly Bookmark[]) => [...moments].sort((a, b) => a.time - b.time)
    setSourceState({
      bookmarks: !isLive && (bookmarks?.length || keepsBookmarks) ? {
        moments: byTime(bookmarks ?? []),
        change: keepsBookmarks ? (moments) => latestOptions.current.onBookmarksChange?.(byTime(moments)) : undefined,
      } : null,
    })
  }, [setSourceState, bookmarks, keepsBookmarks, isLive])

  useEffect(() => {
    setSourceState({
      subtitleSettings: {
        offset: subtitleOffset,
        setOffset: (next) => setSubtitleOffset(clampSubtitleOffset(next)),
        simpleMode,
        simpleModeAvailable: !remote && !textOnlyTrack,
        setSimpleMode,
        renderHeight: subtitleRenderHeight,
        setRenderHeight: (next) => setSubtitleRenderHeight(clampSubtitleRenderHeight(next)),
        fontPreset: subtitleFontPreset,
        setFontPreset: (next) => setSubtitleFontPreset(normalizeSubtitleFontPreset(next)),
        fontScale,
        setFontScale,
        backgroundOpacity,
        setBackgroundOpacity,
        position: subtitlePosition,
        resetPosition: () => setSubtitlePosition(null),
      },
    })
  }, [setSourceState, !!remote, textOnlyTrack, subtitleOffset, simpleMode, subtitleRenderHeight, subtitleFontPreset, fontScale, backgroundOpacity, subtitlePosition])

  const subtitleTracksState = usePlayer((state) => state.subtitleTracks)
  const flushPendingExternalSelect = useCallback(() => {
    const pending = pendingExternalSelectRef.current
    if (!pending) return
    if (staleTracksRef.current !== null) {
      if (player.subtitleTracks === staleTracksRef.current) return
      staleTracksRef.current = null
    }
    if (!player.subtitleTracks.some((track) => track.id === pending.id)) return
    pendingExternalSelectRef.current = null
    flushingExternalSelectRef.current = true
    try {
      Promise.resolve()
        .then(() => player.selectSubtitleTrack(pending.id, pending.byApp))
        .catch((err) => { console.warn('[media-player] external subtitle selection failed:', err) })
    } finally {
      flushingExternalSelectRef.current = false
    }
  }, [player])

  onSelectExternalSubtitleRef.current = (trackId: string) => {
    pendingExternalSelectRef.current = { id: toExternalTrackId(trackId), byApp: true }
    flushPendingExternalSelect()
  }

  const externalSelectId = options.externalSubtitleSelection?.id
  const externalSelectSeq = options.externalSubtitleSelection?.seq
  useEffect(() => {
    if (externalSelectId === undefined || externalSelectSeq === undefined) return
    if (lastExternalSelectSeqRef.current === externalSelectSeq) return
    lastExternalSelectSeqRef.current = externalSelectSeq
    pendingExternalSelectRef.current = { id: toExternalTrackId(externalSelectId), byApp: true }
    flushPendingExternalSelect()
  }, [externalSelectId, externalSelectSeq, flushPendingExternalSelect])

  useEffect(() => {
    flushPendingExternalSelect()
  }, [subtitleTracksState, flushPendingExternalSelect])

  const onExternalSubtitleDropRef = useRef(options.onExternalSubtitleDrop)
  onExternalSubtitleDropRef.current = options.onExternalSubtitleDrop
  const handleSubtitleFileDrop = useCallback(async (files: File[]) => {
    const identity = prevMediaIdentityRef.current
    const allowed = remote ? files.filter((file) => detectSubtitleFormat(file.name) !== 'sup') : files
    const added = await readDroppedSubtitleFiles(allowed)
    if (!added.length || prevMediaIdentityRef.current !== identity) return
    pendingExternalSelectRef.current = { id: toExternalTrackId(added[0]!.id) }
    setDroppedSubtitles((prev) => [...prev, ...added])
    onExternalSubtitleDropRef.current?.(added)
  }, [remote])
  const canPickSubtitleFiles = !remote || !!options.onExternalSubtitleDrop
  const subtitleFileAccept = remote ? '.srt,.vtt,.ass,.ssa' : '.srt,.vtt,.ass,.ssa,.sup'
  useEffect(() => {
    setSourceState({
      pickSubtitleFiles: canPickSubtitleFiles ? handleSubtitleFileDrop : null,
      subtitleFileAccept,
    })
  }, [setSourceState, canPickSubtitleFiles, handleSubtitleFileDrop, subtitleFileAccept])

  const hostFullscreenActive = fullscreen ? fullscreen.active : null
  useEffect(() => {
    onHostFullscreenActive(hostFullscreenActive)
  }, [hostFullscreenActive, onHostFullscreenActive])
  useEffect(() => () => onHostFullscreenActive(null), [onHostFullscreenActive])
  const ownFullscreen = usePlayer((state) => state.fullscreen)
  useScreenTurn(media, hostFullscreenActive ?? ownFullscreen)

  const ambientBars = ambient.configured && ambientVideo !== null && ambient.mounted && ambient.bars
    ? {
        enabled: ambientEnabled,
        video: ambientVideo,
        fillMode: ambient.fillMode,
        fullPage: ambient.area === 'full-page',
        hasFrame: ambientHasFrame,
        reducedMotion: ambientReducedMotion,
      }
    : undefined

  const showToast = useCallback((text: string) => {
    setSourceState({ statusToast: text })
    clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setSourceState({ statusToast: null }), 1800)
  }, [setSourceState])
  const handleSetSeekStep = useCallback((step: number) => {
    const clamped = clampSeekStep(step)
    setSeekStepState(clamped)
    latestOptions.current.onSeekStepChange?.(clamped)
  }, [])
  useEffect(() => {
    setSourceState({
      seekStep,
      setSeekStep: handleSetSeekStep,
      keybinds,
      setKeybind,
      resetKeybinds,
      showToast,
      statsOverlay: ownVideo ? { visible: statsVisible, toggle: toggleStats } : null,
      minimalUi: { enabled: minimalUi, setEnabled: handleSetMinimalUi },
    })
  }, [setSourceState, seekStep, handleSetSeekStep, keybinds, setKeybind, resetKeybinds, showToast, ownVideo, statsVisible, toggleStats, minimalUi, handleSetMinimalUi])

  const mergedEpisodeNavigation = useMemo(() => {
    const list = episodeNavigation?.list ?? options.episodeDrawer
    if (!episodeNavigation && list === undefined) return undefined
    return { ...episodeNavigation, ...(list !== undefined ? { list } : {}) }
  }, [episodeNavigation, options.episodeDrawer])

  const overlayCues = remote ? externalCues : localSimpleCues
  const overlayMedia = remote ? remote.media : video

  return (
    <PlayerWindowContext.Provider value={playerWindow}>
      <LayersContext.Provider value={layer}>
        <Chrome
          ref={setContainer}
          // No element in the remote arm: the media is somebody else's, and whatever renders it is
          // passed in as children. Rendering an idle <video> here would sit over it.
          onVideoRef={remote ? undefined : setVideo}
          onSubtitleRef={keepSubtitleLayer}
          onSubtitleFileDrop={handleSubtitleFileDrop}
          subtitleOverlay={overlayCues.length ? (
            <SubtitleCueOverlay
              cues={overlayCues}
              media={overlayMedia}
              offset={subtitleOffset}
              fontScale={fontScale}
              backgroundOpacity={backgroundOpacity}
              fontPreset={subtitleFontPreset}
              position={subtitlePosition}
              onPositionChange={setSubtitlePosition}
            />
          ) : null}
          overlay={options.overlay}
          controls={options.controls}
          shortcuts={options.shortcuts}
          fullscreen={fullscreen}
          endingOffered={endingOffered}
          episodeNavigation={mergedEpisodeNavigation}
          sourceSwitch={sourceSwitch}
          ambientBars={ambientBars}
          ambientSeamless={ambientSeamless}
          wheelControls={options.wheelControls ?? true}
          activeLayer={layer.layers.find((entry) => entry.enabled)?.label}
        >
          {video && layer.mount && size && !(layer.renderer && (inPictureInPictureWindow || burnedInSubtitles)) ? (
            <VideoLayerCanvas key={size + '/' + (layer.renderer ?? '')} video={video} tap={tap} mount={layer.mount} onCanvasRef={setLayerCanvas} />
          ) : null}
          {media instanceof HTMLVideoElement ? <NativeFullscreenSubtitles video={media} layer={subtitleLayer} /> : null}
          {children}
        </Chrome>
      </LayersContext.Provider>
    </PlayerWindowContext.Provider>
  )
}

const STAGE = 'media-player-stage'

const rootStyle = (showOuterAmbient: boolean) => css`
  /**
   * The chrome's whole scale, in one place.
   *
   * Everything inside is sized against this rather than against \`rem\`, because \`rem\` is root
   * relative and a library cannot own the host page's root font. The old contract was that the host
   * set \`html { font-size: 62.5% }\`, which silently rendered every control 1.6x too large in any app
   * that did not, and could not be met by an app whose own screens are sized against the default.
   * Override it on the player element to rescale the whole chrome.
   */
  --mp-unit: 10px;
  position: relative;
  width: 100%;
  height: 100%;
  overflow: ${showOuterAmbient ? 'visible' : 'hidden'};
`

// #111 against the black inside is deliberate: this is the letterbox around the player box.
const frameStyle = (seamless: boolean) => css`
  /**
   * The chrome's own typeface, for exactly the reason \`--mp-unit\` exists.
   *
   * \`font-family\` inherits, and this library declared it nowhere, so every label drew in whatever the
   * embedding document happened to set, and in the UA's serif where it set nothing. Not hypothetical:
   * stub mounts the player in a second document, \`embed.html\`, which sets no font and loads no face,
   * and the entire settings menu came out in Times New Roman.
   *
   * Named faces only, no bundled webfont. The chrome is a handful of short labels, so a font request
   * on the critical path of a document whose job is to paint video buys a round trip and a flash of
   * unstyled text for nothing.
   *
   * Read through \`var()\` so a host with a brand face sets \`--mp-font-family\` on any ancestor and it
   * inherits in. A bare \`font-family\` on the host can no longer reach the chrome: this declaration is
   * on the player element itself and beats anything inherited.
   */
  font-family: var(
    --mp-font-family,
    system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif,
    'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji'
  );

  /**
   * The chrome's default ink, same argument again.
   *
   * Most text here names its own colour, but the two time readouts do not: the elapsed/duration pair
   * and the seekbar's hover time carry a font token and a black text-shadow and nothing else.
   * Inherited from a host that declares none that resolves to \`canvastext\`, which is black text under
   * a black halo on a dark gradient.
   */
  color: #fff;

  /**
   * The settings menu scrolls, and a UA that has not been told the surface is dark paints that
   * scrollbar in its light theme: a white track down the side of a #1c1c1c menu. Declared here rather
   * than asked of the host, so it reaches the menu and nothing outside the player.
   */
  color-scheme: dark;

  /* The chrome is drawn over the film, whatever colours the system wants for a page. The menus take those. */
  forced-color-adjust: none;

  /**
   * The other half of owning the chrome's own scale.
   *
   * Every control here is authored against a border box, which this library's dev app sets globally
   * and a host page has no reason to. Shipped without it, anything that is \`width: 100%\` AND carries
   * padding overflows its own box: the top bar ran 32px past the player and clipped the right end of
   * whatever the app had put there. Scoped to the player's subtree so it cannot reach the host's
   * layout, and only \`box-sizing\`, because zeroing margins here would reach the app's own content.
   */
  &, & *, & *::before, & *::after {
    box-sizing: border-box;
  }

  display: flex;
  justify-content: center;
  background-color: ${seamless ? 'transparent' : '#111'};
  height: 100%;
  width: 100%;
  overflow: hidden;
  position: relative;

  /* No box of its own in the page. In a picture in picture window it takes this element's classes instead. */
  & > .${STAGE} {
    display: contents;
  }
`

const placeholderStyle = css`
  align-self: center;

  button {
    ${fonts.bMedium.medium}
    color: #fff;
    background: none;
    border: 1px solid rgba(255, 255, 255, 0.4);
    border-radius: calc(0.4 * var(--mp-unit));
    padding: calc(0.8 * var(--mp-unit)) calc(1.6 * var(--mp-unit));
    cursor: pointer;
  }

  button:hover {
    background-color: rgba(255, 255, 255, 0.1);
  }

  button:focus-visible {
    outline: 2px solid #fff;
    outline-offset: 2px;
  }
`

/** What stays in the page while the player is in its picture in picture window. */
const PictureInPicturePlaceholder = () => {
  const { format } = useLabels()
  const away = usePlayer((state) => state.inPictureInPictureWindow)
  const toggle = usePlayer((state) => state.togglePictureInPicture)
  if (!away || !toggle) return null
  return (
    <div css={placeholderStyle}>
      <button type='button' onClick={toggle}>{format(LABELS.exitPictureInPicture)}</button>
    </div>
  )
}

const MediaPlayerSurface = ({
  options,
  ambient,
}: {
  options: MediaPlayerOptions & { children?: ReactNode }
  ambient: ResolvedAmbientConfig
}) => {
  // Rendered through a portal so the player can move into a Document Picture-in-Picture window: React listens for
  // events on a portal's container, which goes along, and would hear nothing from there on its root's. Made here
  // rather than by React, so the player is in the page by the end of the first commit, where a host's effect looks for
  // its video.
  const [stage] = useState(() =>
    typeof document === 'undefined' ? null : Object.assign(document.createElement('div'), { className: STAGE }))
  const [ambientVideo, setAmbientVideo] = useState<HTMLVideoElement | null>(null)
  const [servedFullscreenActive, setServedFullscreenActive] = useState<boolean | null>(null)
  const ownFullscreen = usePlayer((state) => state.fullscreen)
  const inWindow = usePlayer((state) => state.inPictureInPictureWindow)
  const playbackError = usePlayer((state) => state.playbackError)
  const activeFullscreen = servedFullscreenActive ?? (options.fullscreen ? options.fullscreen.active : ownFullscreen)
  const ambientAvailable = ambient.configured && ambientVideo !== null
  const ambientLive = ambientAvailable && ambient.enabled && !playbackError
  const reducedMotion = useReducedMotion(stage?.ownerDocument.defaultView ?? undefined, ambientLive)
  const hasFrame = useVideoHasFrame(ambientVideo, ambientLive && (ambient.bars || ambient.area === 'full-page'))
  const seamlessFullPage = ambientLive
    && ambient.glow
    && ambient.area === 'full-page'
    && !activeFullscreen
    && !inWindow
    && !reducedMotion
    && hasFrame

  // never while the stage is in a picture in picture window, which moves it back itself
  const place = useCallback((root: HTMLDivElement | null) => {
    if (root && stage && !stage.parentNode) root.prepend(stage)
  }, [stage])

  return (
    <>
      {ambientAvailable && ambient.mounted && ambient.glow
        ? (
          <AmbientGlow
            video={ambientVideo}
            enabled={ambientLive}
            fullscreen={activeFullscreen}
            inWindow={inWindow}
            reducedMotion={reducedMotion}
            area={ambient.area}
            spread={ambient.spread}
            fillMode={ambient.fillMode}
          />
        )
        : null}
      <div className='media-player-frame' css={frameStyle(seamlessFullPage)} ref={place}>
        {stage && createPortal(
          <PlayerRoot
            options={options}
            stage={stage}
            ambient={ambient}
            ambientEnabled={ambientLive}
            ambientSeamless={seamlessFullPage}
            ambientHasFrame={hasFrame}
            ambientReducedMotion={reducedMotion}
            onAmbientVideo={setAmbientVideo}
            onHostFullscreenActive={setServedFullscreenActive}
          >
            {options.children}
          </PlayerRoot>,
          stage,
        )}
        <PictureInPicturePlaceholder />
      </div>
    </>
  )
}

export const MediaPlayer = (props: MediaPlayerOptions & { children?: ReactNode }) => {
  const options = withSettings(props)
  const ambientConfig = typeof options.ambientMode === 'object' && options.ambientMode !== null
    ? options.ambientMode
    : undefined
  const ambientConfigured = options.ambientMode !== null
  const ambientPropEnabled = typeof options.ambientMode === 'boolean'
    ? options.ambientMode
    : (ambientConfig ? (ambientConfig.enabled ?? true) : false)
  const [ambientEnabled, setAmbientEnabled] = useState(ambientPropEnabled)
  const [ambientMounted, setAmbientMounted] = useState(ambientConfigured && ambientPropEnabled)
  useEffect(() => { setAmbientEnabled(ambientPropEnabled) }, [ambientPropEnabled])
  useEffect(() => {
    if (!ambientConfigured) {
      setAmbientMounted(false)
      return
    }
    if (ambientEnabled) setAmbientMounted(true)
  }, [ambientConfigured, ambientEnabled])
  const onAmbientModeChangeRef = useRef(options.onAmbientModeChange)
  onAmbientModeChangeRef.current = options.onAmbientModeChange
  const toggleAmbientEnabled = useCallback((enabled: boolean) => {
    setAmbientEnabled(enabled)
    if (enabled) setAmbientMounted(true)
    onAmbientModeChangeRef.current?.(enabled)
  }, [])

  const ambient = useMemo<ResolvedAmbientConfig>(() => ({
    configured: ambientConfigured,
    mounted: ambientMounted,
    enabled: ambientEnabled,
    area: coerceAmbientArea(ambientConfig?.area),
    spread: coerceAmbientSpread(ambientConfig?.spread),
    fillMode: coerceAmbientFillMode(ambientConfig?.fillMode),
    glow: ambientConfig?.glow ?? true,
    bars: ambientConfig?.bars ?? true,
    setEnabled: toggleAmbientEnabled,
  }), [
    ambientConfigured,
    ambientMounted,
    ambientEnabled,
    ambientConfig?.area,
    ambientConfig?.spread,
    ambientConfig?.fillMode,
    ambientConfig?.glow,
    ambientConfig?.bars,
    toggleAmbientEnabled,
  ])

  const showOuterAmbient = ambient.configured && ambient.enabled && ambient.glow

  return (
    <div css={rootStyle(showOuterAmbient)}>
      <Player.Provider>
        <LabelsProvider language={options.language}>
          <MediaPlayerSurface options={options} ambient={ambient} />
        </LabelsProvider>
      </Player.Provider>
    </div>
  )
}

export default MediaPlayer
