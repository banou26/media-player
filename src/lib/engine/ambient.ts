import type { AmbientArea, AmbientBarState, AmbientFillMode, AmbientState } from '../ambient'

import { ambientBarOpacity as barOpacity, ambientOpacity as glowOpacity, createAmbientRenderer } from '../ambient'

import { pictureChange, pictures } from './picture'
import { softwareFrame, softwareSurfaces } from './video-surface'

export type { AmbientArea, AmbientFillMode } from '../ambient'
export {
  AMBIENT_AREA_DEFAULT,
  AMBIENT_FILL_MODE_DEFAULT,
  AMBIENT_SPREAD_DEFAULT,
  AMBIENT_SPREAD_MAX,
  AMBIENT_SPREAD_MIN,
  coerceAmbientArea,
  coerceAmbientFillMode,
  coerceAmbientSpread,
} from '../ambient'

/** Configure the player glow, the matte bars, or both. */
export type AmbientModeOptions = {
  /** Whether ambient lighting is enabled (defaults to `true` when this options object is passed). */
  enabled?: boolean
  /** Where the outer halo extends around the player (`'around'`, `'sides'`, `'top-bottom'`, `'full-page'`). */
  area?: AmbientArea
  /** Halo spread percentage clamped to `25..200` (default `100`). */
  spread?: number
  /** How video colors fill the glow and inner bar backdrop (`'edge'`, `'stretch'`, `'average'`, `'vivid'`). */
  fillMode?: AmbientFillMode
  /** Whether the outer ambient halo behind the player is shown (default `true`). */
  glow?: boolean
  /** Whether inner colored matte bars behind letterboxed/pillarboxed frames are shown (default `true`). */
  bars?: boolean
}

// A software decoder paints to a replaceable canvas while the video remains the clock.
export const { computeAmbientGlowVars, formatAmbientFilter, subscribeAmbientVideo } = createAmbientRenderer({
  unit: '--mp-unit',
  canvasSource: { get: video => softwareSurfaces.get(video), frameEvent: softwareFrame },
  orientation: { get: video => pictures.get(video), changeEvent: pictureChange },
})

type WindowState<T> = Omit<T, 'docked'> & { inWindow?: boolean }

/** Document PiP hides both layers, independently of the fullscreen state. */
export const ambientOpacity = ({ inWindow, ...state }: WindowState<AmbientState>) =>
  glowOpacity({ ...state, docked: inWindow })

export const ambientBarOpacity = ({ inWindow, ...state }: WindowState<AmbientBarState>) =>
  barOpacity({ ...state, docked: inWindow })
