import type { SoundPreset } from '../audio/sound-presets'
import type { SubtitleFontPreset } from '../engine/subtitle-format'
import type { SubtitlePosition } from '../utils/external-subtitles'
import type { MediaPlayerLocalOptions, MediaPlayerOptions } from './video-player'

import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * What a viewer chose in the player's own menus, by name. Plain data, so an app can store it or send it to another
 * document. What they never touched is absent, and there the app's own options apply, then the player's defaults.
 */
export type PlayerSettings = {
  /** 0 to 1, as `HTMLMediaElement.volume`. */
  volume?: number
  muted?: boolean
  normalizeVolume?: boolean
  /** null for the original sound. */
  soundPreset?: SoundPreset | null
  ambientMode?: boolean
  autoplayNext?: boolean
  /** As `preferredAudioLanguage`. */
  audioLanguage?: string
  /** As `preferredSubtitleLanguage`, null for off. */
  subtitleLanguage?: string | null
  alwaysShowSubtitles?: boolean
  /** Pause playback automatically when the tab becomes hidden and resume when visible again. */
  pauseOnHidden?: boolean
  /** Request picture-in-picture automatically when the tab becomes hidden during playback. */
  autoPictureInPicture?: boolean
  /** Seek step duration in seconds (1 to 50) shared by arrow keys, double-tap seek, and Shift+scroll. */
  seekStep?: number
  /** Custom keyboard shortcut overrides keyed by shortcut id. */
  keybinds?: Record<string, string[]>
  /** Hide non-essential chrome during playback. */
  minimalUi?: boolean
  /** The look of plain subtitles, and of styled ones while `simpleSubtitles` is on. The text's size, 0.5 to 2. */
  subtitleSize?: number
  /** Opacity of the box behind the text, 0 to 1. */
  subtitleBackground?: number
  /** Where the text was dragged to, null for the bottom. */
  subtitlePosition?: SubtitlePosition | null
  simpleSubtitles?: boolean
  /** Maximum ASS/libass render height in pixels (0 for auto/uncapped). */
  subtitleRenderHeight?: number
  /** Optional dialogue font-family override preset. */
  subtitleFont?: SubtitleFontPreset
  /** The `preference` of the layer drawn over the picture, null for none. */
  videoLayer?: string | null
  /** The profile of `@banou/media-player/cadence`, as it reports it. */
  cadence?: Record<string, unknown>
}

/**
 * `options` with the viewer's settings in the place of the app's, and each change they make reported once more, under
 * its name, to `onSettingsChange`.
 */
export const withSettings = <T extends MediaPlayerOptions>(options: T): T => {
  const { settings = {}, onSettingsChange } = options
  if (!options.settings && !onSettingsChange) return options
  // the local arm's options are absent from the remote one, where nothing reads what is added here
  const app = options as MediaPlayerLocalOptions
  const report = <K extends keyof PlayerSettings, V extends PlayerSettings[K]>(name: K, listener?: (value: V, byApp?: boolean) => void) =>
    (value: V, byApp?: boolean) => {
      listener?.(value, byApp)
      if (!byApp) onSettingsChange?.({ [name]: value })
    }
  const { ambientMode } = settings
  return {
    ...options,
    ambientMode: ambientMode === undefined || app.ambientMode === null ? app.ambientMode
      : typeof app.ambientMode === 'object' ? { ...app.ambientMode, enabled: ambientMode } : ambientMode,
    onAmbientModeChange: report('ambientMode', app.onAmbientModeChange),
    // without the app's there is no switch to set
    autoplayNext: app.autoplayNext === undefined ? undefined : settings.autoplayNext ?? app.autoplayNext,
    onAutoplayNextChange: report('autoplayNext', app.onAutoplayNextChange),
    normalizeVolume: settings.normalizeVolume ?? app.normalizeVolume,
    onNormalizeVolumeChange: report('normalizeVolume', app.onNormalizeVolumeChange),
    preferredAudioLanguage: settings.audioLanguage ?? app.preferredAudioLanguage,
    onPreferredAudioLanguageChange: report('audioLanguage', app.onPreferredAudioLanguageChange),
    preferredSubtitleLanguage: settings.subtitleLanguage === undefined ? app.preferredSubtitleLanguage : settings.subtitleLanguage,
    onPreferredSubtitleLanguageChange: report('subtitleLanguage', app.onPreferredSubtitleLanguageChange),
    alwaysShowSubtitles: settings.alwaysShowSubtitles ?? app.alwaysShowSubtitles,
    onAlwaysShowSubtitlesChange: report('alwaysShowSubtitles', app.onAlwaysShowSubtitlesChange),
    pauseOnHidden: settings.pauseOnHidden ?? options.pauseOnHidden,
    onPauseOnHiddenChange: report('pauseOnHidden', options.onPauseOnHiddenChange),
    autoPictureInPicture: settings.autoPictureInPicture ?? options.autoPictureInPicture,
    onAutoPictureInPictureChange: report('autoPictureInPicture', options.onAutoPictureInPictureChange),
    seekStep: settings.seekStep ?? options.seekStep,
    onSeekStepChange: report('seekStep', options.onSeekStepChange),
    keybinds: settings.keybinds ?? options.keybinds,
    onKeybindsChange: report('keybinds', options.onKeybindsChange),
    minimalUi: settings.minimalUi ?? options.minimalUi,
    onMinimalUiChange: report('minimalUi', options.onMinimalUiChange),
  }
}

type Kept<K extends keyof PlayerSettings> = Exclude<PlayerSettings[K], undefined>

/** A setting with no option of its own: what the app kept, else `initial`, and from then on what the viewer makes of it. */
export const useSetting = <K extends keyof PlayerSettings>(
  { settings, onSettingsChange }: MediaPlayerOptions,
  name: K,
  initial: Kept<K>,
  clamp: (value: Kept<K>) => Kept<K> = (value) => value,
) => {
  const kept = settings?.[name] as Kept<K> | undefined
  const start = () => kept === undefined ? initial : clamp(kept)
  const [value, setValue] = useState(start)
  // by value, since an app may parse its settings anew for every render
  useEffect(() => setValue(start), [JSON.stringify(kept)])
  const report = useRef(onSettingsChange)
  report.current = onSettingsChange
  const change = useCallback((next: Kept<K>) => {
    setValue(clamp(next))
    report.current?.({ [name]: clamp(next) })
  }, [name])
  return [value, change] as const
}
