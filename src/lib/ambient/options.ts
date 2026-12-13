/** Which edges of the stage the glow extends beyond. */
export type AmbientArea = 'around' | 'sides' | 'top-bottom' | 'full-page'

/** How the source frame colors reach the surrounding canvas. */
export type AmbientFillMode = 'edge' | 'stretch' | 'average' | 'vivid'

export const AMBIENT_OPACITY = 0.72
export const AMBIENT_BAR_OPACITY = 0.88

/** Host visibility and accessibility settings for an outer glow. */
export type AmbientState = {
  enabled: boolean
  fullscreen: boolean
  docked?: boolean
  reducedMotion: boolean
}

/** Additional conditions for revealing the inner matte bars. */
export type AmbientBarState = AmbientState & {
  hasFrame: boolean
  blocked?: boolean
  fullPage?: boolean
  allowFullscreen?: boolean
}

/** Hide the outer glow when the player is detached, fullscreen or motion is reduced. */
export const ambientOpacity = ({ enabled, fullscreen, docked, reducedMotion }: AmbientState) =>
  enabled && !fullscreen && !docked && !reducedMotion ? AMBIENT_OPACITY : 0

/** Only reveal matte bars once a frame is available and no full-page backdrop replaces them. */
export const ambientBarOpacity = ({ enabled, fullscreen, docked, reducedMotion, hasFrame, blocked, fullPage = false, allowFullscreen = false }: AmbientBarState) =>
  enabled && (!fullscreen || allowFullscreen) && !docked && !reducedMotion && !fullPage && hasFrame && !blocked ? AMBIENT_BAR_OPACITY : 0

export const AMBIENT_AREA_DEFAULT: AmbientArea = 'around'
export const AMBIENT_FILL_MODE_DEFAULT: AmbientFillMode = 'edge'
export const AMBIENT_SPREAD_MIN = 25
export const AMBIENT_SPREAD_MAX = 200
export const AMBIENT_SPREAD_DEFAULT = 100

const AREA_SET = new Set<string>(['around', 'sides', 'top-bottom', 'full-page'])
const FILL_SET = new Set<string>(['edge', 'stretch', 'average', 'vivid'])

/** Use the default halo for unknown area settings. */
export const coerceAmbientArea = (value: unknown): AmbientArea =>
  typeof value === 'string' && AREA_SET.has(value) ? value as AmbientArea : AMBIENT_AREA_DEFAULT

/** Clamp the spread percentage and discard non-finite settings. */
export const coerceAmbientSpread = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return AMBIENT_SPREAD_DEFAULT
  return Math.round(Math.min(AMBIENT_SPREAD_MAX, Math.max(AMBIENT_SPREAD_MIN, value)))
}

/** Use edge matching for unknown fill settings. */
export const coerceAmbientFillMode = (value: unknown): AmbientFillMode =>
  typeof value === 'string' && FILL_SET.has(value) ? value as AmbientFillMode : AMBIENT_FILL_MODE_DEFAULT

/** The blur, saturation and brightness an ambient layer gets, kept apart so a canvas can bake them in with `ctx.filter`. */
export type AmbientFilter = {
  blurUnits: number
  saturate: number
  brightness: number
}

export const AMBIENT_BARS_FILTER_DEFAULT: AmbientFilter = { blurUnits: 3.8, saturate: 1.55, brightness: 0.92 }
export const AMBIENT_BARS_FILTER_VIVID: AmbientFilter = { blurUnits: 3.8, saturate: 2.1, brightness: 1.02 }

/** Position, mask and filter for the glow wrapper and its oversized canvas. */
export type AmbientGlowVars = {
  position: 'absolute' | 'fixed'
  top: string
  right: string
  bottom: string
  left: string
  bleed: string
  mask: string
  /** `filterSpec` as a CSS `filter` value. */
  filter: string
  filterSpec: AmbientFilter
  opacityScale: number
}

const MASK_AROUND_HORIZONTAL = 'linear-gradient(90deg, transparent 0%, rgba(0, 0, 0, 0.65) 5%, rgba(0, 0, 0, 1) 11%, rgba(0, 0, 0, 1) 89%, rgba(0, 0, 0, 0.65) 95%, transparent 100%)'
const MASK_AROUND_VERTICAL = 'linear-gradient(180deg, transparent 0%, rgba(0, 0, 0, 0.7) 7%, rgba(0, 0, 0, 1) 15%, rgba(0, 0, 0, 1) 82%, rgba(0, 0, 0, 0.65) 92%, transparent 100%)'
const MASK_AROUND = `${MASK_AROUND_HORIZONTAL}, ${MASK_AROUND_VERTICAL}`
const MASK_SIDES_HORIZONTAL = 'linear-gradient(90deg, transparent 0%, rgba(0, 0, 0, 0.55) 14%, rgba(0, 0, 0, 1) 30%, rgba(0, 0, 0, 1) 70%, rgba(0, 0, 0, 0.55) 86%, transparent 100%)'
const MASK_SIDES_VERTICAL = 'linear-gradient(180deg, transparent 0%, rgba(0, 0, 0, 1) 3%, rgba(0, 0, 0, 1) 97%, transparent 100%)'
const MASK_SIDES = `${MASK_SIDES_HORIZONTAL}, ${MASK_SIDES_VERTICAL}`
const MASK_TOP_BOTTOM_VERTICAL = 'linear-gradient(180deg, transparent 0%, rgba(0, 0, 0, 0.72) 8%, rgba(0, 0, 0, 1) 18%, rgba(0, 0, 0, 1) 82%, rgba(0, 0, 0, 0.72) 92%, transparent 100%)'
const MASK_TOP_BOTTOM_HORIZONTAL = 'linear-gradient(90deg, transparent 0%, rgba(0, 0, 0, 1) 2.5%, rgba(0, 0, 0, 1) 97.5%, transparent 100%)'
const MASK_TOP_BOTTOM = `${MASK_TOP_BOTTOM_VERTICAL}, ${MASK_TOP_BOTTOM_HORIZONTAL}`

/** CSS lengths use the root font size unless the host provides a pixel-valued custom property. */
export type AmbientUnit = `--${string}`

export const createLayout = (unit?: AmbientUnit) => {
  const length = (value: number) => unit
    ? `calc(${value.toFixed(2)} * var(${unit}))`
    : `${value.toFixed(2)}rem`

  /** CSS fallback for browsers that cannot bake the filter into a canvas. */
  const formatAmbientFilter = ({ blurUnits, saturate, brightness }: AmbientFilter) =>
    `blur(${length(blurUnits)}) saturate(${saturate}) brightness(${brightness})`

  /** The portrait preset widens the glow around a narrow, vertical stage. */
  const computeAmbientGlowVars = (
    area: AmbientArea,
    spread: number,
    fillMode: AmbientFillMode,
    portrait = false,
  ): AmbientGlowVars => {
    const safeArea = coerceAmbientArea(area)
    const scale = coerceAmbientSpread(spread) / 100
    const safeFill = coerceAmbientFillMode(fillMode)
    const offset = (base: number) => base === 0 ? '0px' : length(-base * scale)
    const baseBlur = 7.6 * (0.65 + 0.35 * scale)
    const blurUnits = Math.min(13.5, Math.max(4.2, safeArea === 'full-page' ? baseBlur * 1.2 : baseBlur))
    const filterSpec = { blurUnits, ...filters[safeFill] }
    const opacityScale = safeFill === 'vivid' ? 1.15 : safeFill === 'average' ? 0.95 : safeArea === 'full-page' ? 0.85 : 1
    const [top, side, bottom, mask] = (portrait ? vertical : horizontal)[safeArea]
    return {
      position: safeArea === 'full-page' ? 'fixed' : 'absolute',
      top: offset(top),
      right: offset(side),
      bottom: offset(bottom),
      left: offset(side),
      bleed: length(blurUnits * 3),
      mask,
      filter: formatAmbientFilter(filterSpec),
      filterSpec,
      opacityScale,
    }
  }

  return { computeAmbientGlowVars, formatAmbientFilter }
}

const filters = {
  edge: { saturate: 1.65, brightness: 1.08 },
  stretch: { saturate: 1.55, brightness: 1.06 },
  average: { saturate: 1.45, brightness: 1.05 },
  vivid: { saturate: 2.2, brightness: 1.16 },
}

type Layout = Record<AmbientArea, [top: number, side: number, bottom: number, mask: string]>

// A top-level lookup on another layout retains its masks even in bundles that never use ambient.
const fullPage: Layout['full-page'] = [0, 0, 0, 'none']

const horizontal: Layout = {
  around: [4.8, 6.4, 11.2, MASK_AROUND],
  sides: [0, 9.6, 0, MASK_SIDES],
  'top-bottom': [6.4, 0, 12.8, MASK_TOP_BOTTOM],
  'full-page': fullPage,
}

const vertical: Layout = {
  around: [7.2, 14, 10.8, MASK_AROUND],
  sides: [0, 16, 0, MASK_SIDES],
  'top-bottom': [8, 0, 10, MASK_TOP_BOTTOM],
  'full-page': fullPage,
}
