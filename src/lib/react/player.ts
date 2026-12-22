import type { CreatePlayerResult } from '@videojs/react'
import type { PlayerMedia } from './media'
import type { PlayerSettings } from './settings'
import type { SourceState } from './source-feature'

import {
  definePlayerFeature,
  fullscreenFeature as builtInFullscreenFeature,
  pipFeature as builtInPipFeature,
  videoFeatures,
} from '@videojs/core/dom'
import { createPlayer } from '@videojs/react'

import { expiredLiveResumeTime, resolveMediaSeekWindow } from '../utils/seek-window'
import { isSilent } from '../utils/volume-utils'
import { fullscreenFeature } from './fullscreen-feature'
import { sourceFeature } from './source-feature'

type PipState = Omit<ReturnType<typeof builtInPipFeature.state>, 'togglePictureInPicture'>

// Omit `togglePictureInPicture` here because `sourceFeature` replaces it with composite/Document PiP control.
const pipFeature = definePlayerFeature<PipState>({
  name: builtInPipFeature.name,
  state: (ctx) => Object.fromEntries(
    Object.entries(builtInPipFeature.state(ctx)).filter(([key]) => key !== 'togglePictureInPicture'),
  ) as PipState,
  attach: (ctx) => builtInPipFeature.attach?.(ctx as Parameters<NonNullable<typeof builtInPipFeature.attach>>[0]),
})

const features = videoFeatures.map((feature) => (
  feature === builtInFullscreenFeature ? fullscreenFeature
    : feature === builtInPipFeature ? pipFeature
      : feature
)) as unknown as typeof videoFeatures

// The preset plus our own source state, so the chrome reads one store rather than a store and a
// context. createPlayer's generic overload infers the state from the whole tuple, so the extra
// feature's fields are as typed as the built-in ones.
export const Player = createPlayer({
  features: [...features, sourceFeature],
  displayName: 'MediaPlayer',
})

/**
 * Typed player state, to be used instead of the `usePlayer` from `@videojs/react`, whose fields come
 * back as `unknown`. With no selector it returns the store without subscribing; with one it subscribes.
 */
export const usePlayer: typeof Player.usePlayer = Player.usePlayer

export type PlayerStore = typeof Player extends CreatePlayerResult<infer Store> ? Store : never

/**
 * Runs what a control of the player does to the sound, and tells the app what that changed. The media's own
 * `volumechange` fires as well for the app, for an embedder and for a start the browser only allows muted, so the sound
 * it starts from may not be what the viewer chose.
 */
export const keepVolume = (
  player: { readonly target: { media?: unknown } | null, keepSettings: SourceState['keepSettings'] }, act: () => void,
) => {
  const media = player.target?.media as PlayerMedia | undefined
  const { volume, muted } = media ?? {}
  // the store's unmute brings the sound back from exactly 0 only
  if (media && isSilent(volume ?? 1)) media.volume = 0
  act()
  const change: PlayerSettings = {}
  if (media?.volume !== volume) change.volume = media?.volume
  if (media?.muted !== muted) change.muted = media?.muted
  if (Object.keys(change).length) player.keepSettings(change)
}

/**
 * Where the playhead is, or is going: a seek waiting for its data is only in `seekingTo`, and the store hears of the
 * media's own time only four times a second.
 */
export const playheadOf = (
  player: { readonly target: { media?: unknown } | null, readonly state: Pick<SourceState, 'seekingTo'> },
) => player.state.seekingTo ?? (player.target!.media as PlayerMedia).currentTime

type PlaybackTarget = {
  readonly paused: boolean
  readonly target: { media?: unknown } | null
  play: () => Promise<void>
  pause: () => void
  seek: (time: number) => Promise<number>
}

/** Toggles playback, advancing a paused live playhead into the active window if its old frame expired. */
export const togglePlayerPlayback = (
  player: PlaybackTarget,
  requestSeek?: (time: number, now?: boolean) => void,
) => {
  const media = player.target?.media as PlayerMedia | undefined
  const isPaused = media ? media.paused : player.paused
  if (!isPaused) {
    player.pause()
    return
  }
  if (media && media.duration === Number.POSITIVE_INFINITY) {
    const { window } = resolveMediaSeekWindow(media)
    const resumeAt = expiredLiveResumeTime(window, media.currentTime, media.buffered)
    if (resumeAt !== undefined) {
      if (requestSeek) requestSeek(resumeAt)
      else void player.seek(resumeAt)
    }
  }
  void player.play().catch(() => {})
}
