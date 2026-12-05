import {
  definePlayerFeature,
  fullscreenFeature as builtInFullscreenFeature,
  pipFeature as builtInPipFeature,
  videoFeatures,
} from '@videojs/core/dom'
import { createPlayer } from '@videojs/react'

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

export type PlayerStore = ReturnType<typeof Player.usePlayer>
