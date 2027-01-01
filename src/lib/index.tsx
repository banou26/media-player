/// <reference types="@emotion/react/types/css-prop" />

export { MediaPlayer, default } from './react/video-player'
export type { SwitchableLayer, VideoLayer, VideoLayerInstance } from './react/components/video-layer'
export type {
  Bookmark,
  BrowseSubtitles,
  EpisodeNavigation,
  EpisodeStep,
  ExternalSubtitleSelection,
  ExternalSubtitleTrack,
  SourceSwitch,
  HostFullscreen,
  MediaPlayerOptions,
  MediaPlayerLocalOptions,
  MediaPlayerRemoteOptions,
  MediaPlayerSource,
} from './react/video-player'

// A media the player drives but does not own, for a source whose video lives somewhere unreachable.
export { SubtitleCueOverlay } from './react/components/cue-overlay'
export type { SubtitleCueMedia } from './react/components/cue-overlay'
export { isDelegatedTracks, isExternalThumbnails } from './react/media'
export type {
  DelegatedSelection,
  DelegatedTracks,
  ExternalThumbnails,
  PassThroughPictureInPicture,
  PlayerMedia,
  TimeRangesLike,
} from './react/media'

export type { PlayerSettings } from './react/settings'
export type { SleepTimer } from './react/hooks/use-sleep-timer'
export { Player, usePlayer } from './react/player'
export type { PlayerStore } from './react/player'

// Source state lives on the player store next to the built-in playback state, so `usePlayer` is the
// only hook the chrome needs.
export { sourceFeature } from './react/source-feature'
export type {
  AmbientModeControl, AutoplayNextControl, BookmarksControl, DownloadedRange, PassThroughControl, PictureControl,
  PlaybackErrorEntry, SleepTimerControl, SnapshotControl, SoundOutputControl, SoundPresetsControl, SourceState,
  SubtitleSettingsControl, ViewportBox, VolumeNormalizerControl,
} from './react/source-feature'
export type { SoundOutput } from './audio/sound-output'
export type { SoundPreset } from './audio/sound-presets'

export { allowAutoplay } from './engine/autoplay'
export { attachDeband, canDeband, createDebandLayer } from './deband'
export type { DebandOptions } from './deband'

export { useSeekThumbnails } from './react/hooks/use-thumbnails'
export { usePictureInPicture } from './react/hooks/use-picture-in-picture'

export { inputToRemuxerInput } from './utils/source'
export type { RemuxerInput } from './utils/source'
export {
  DEFAULT_SUBTITLE_SETTINGS,
  clampSubtitleBackgroundOpacity,
  clampSubtitleFontScale,
  clampSubtitleOffset,
  clampSubtitlePosition,
  detectSubtitleFormat,
  isSubtitleFile,
  readDroppedSubtitleFiles,
  subtitleLabelFromFilename,
} from './utils/external-subtitles'
export type { SubtitlePosition, SubtitleSettings } from './utils/external-subtitles'

// The engine is also published on its own subpath for consumers that want the pipeline with no React.
export type {
  AmbientArea,
  AmbientFillMode,
  AmbientModeOptions,
  AudioStream,
  BufferedRange,
  CorePlaybackOutput,
  ExternalSubtitleFormat,
  GeneratedThumbnail,
  MediaChapter,
  MediaDetails,
  MediaIndex,
  PgsComposition,
  PgsDisplaySet,
  PgsSubtitleRenderer,
  PgsSubtitleRendererOptions,
  PictureInPictureController,
  PlaybackController,
  PlaybackOptions,
  PlaybackOutput,
  SnapshotOptions,
  SubtitleCue,
  SubtitleStream,
  ThumbnailImage,
} from './engine'
export {
  startPlayback,
  createThumbnailGenerator,
  createSubtitleRenderer,
  createPictureInPicture,
  captureSnapshot,
  snapshotFilename,
  downloadSnapshot,
  parseSupFile,
  createPgsPacketParser,
  findPgsDisplaySet,
  createPgsSubtitleRenderer,
  SUBTITLES_OFF,
  toAssSubtitles,
  parseSubtitleCues,
  activeSubtitleCues,
  stripAssFormatting,
} from './engine'

export type { RemoteExternalSubtitleTrack } from './remote'
