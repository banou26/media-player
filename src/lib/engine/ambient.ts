import { hasVideoFrame, softwareFrame, softwareSurfaces, videoSize } from './video-surface'
export type AmbientArea = 'around' | 'sides' | 'top-bottom' | 'full-page'

export type AmbientFillMode = 'edge' | 'stretch' | 'average' | 'vivid'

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

export const AMBIENT_OPACITY = 0.72
export const AMBIENT_BAR_OPACITY = 0.88
export const AMBIENT_AREA_DEFAULT: AmbientArea = 'around'
export const AMBIENT_FILL_MODE_DEFAULT: AmbientFillMode = 'edge'
export const AMBIENT_SPREAD_MIN = 25
export const AMBIENT_SPREAD_MAX = 200
export const AMBIENT_SPREAD_DEFAULT = 100

export const AMBIENT_SAMPLE_WIDTH = 32
export const AMBIENT_SAMPLE_HEIGHT = 18
export const AMBIENT_GLOW_GRID_WIDTH = 8
export const AMBIENT_GLOW_GRID_HEIGHT = 5

/**
 * How often the video is read back. Reading every frame cost 78 ms a second (7.8%) of the main thread
 * at 1080p in Chrome 159 on Metal, while CSS blur was the source of software
 * GPU frame drops when baked canvases were absent.
 */
export const AMBIENT_INTERVAL_MS = 100
/** How often a baked glow repaints between two samples while it eases toward the newest one. */
export const AMBIENT_PAINT_INTERVAL_MS = 30
export const AMBIENT_BLEND_TAU_MS = 45
export const AMBIENT_MIN_BLEND_ALPHA = 0.2
export const AMBIENT_SNAP_DT_MS = 250
/** Below this many 8-bit levels between the painted glow and the newest sample, the glow stops repainting. */
export const AMBIENT_SETTLED_LEVELS = 2
/** The blur, in canvas pixels, a baked canvas is sized for: a few pixels keeps the stretched result free of banding. */
export const AMBIENT_BAKED_BLUR_PX = 4

export const AMBIENT_BARS_FILTER_DEFAULT: AmbientFilter = { blurUnits: 3.8, saturate: 1.55, brightness: 0.92 }
export const AMBIENT_BARS_FILTER_VIVID: AmbientFilter = { blurUnits: 3.8, saturate: 2.1, brightness: 1.02 }

const AMBIENT_READBACK_SETTLED_MS = 200
const AMBIENT_READBACK_ACTIVE_MS = 300
const BLACK_THRESHOLD = 28
const SIGNAL_THRESHOLD = 36
const MAX_CROP_FRACTION = 0.2
const EDGE_MARGIN_EPSILON = 0.05

export type AmbientState = {
  enabled: boolean
  fullscreen: boolean
  inWindow?: boolean
  reducedMotion: boolean
}

export type AmbientBarState = AmbientState & {
  hasFrame: boolean
  fullPage?: boolean
}

/** The blur (in `--mp-unit` multiples), saturation, and brightness an ambient layer gets. */
export type AmbientFilter = {
  blurUnits: number
  saturate: number
  brightness: number
}

export type AmbientGlowVars = {
  position: 'absolute' | 'fixed'
  top: string
  right: string
  bottom: string
  left: string
  bleed: string
  mask: string
  /** `filterSpec` as a CSS `filter` value using `var(--mp-unit)`. */
  filter: string
  filterSpec: AmbientFilter
  opacityScale: number
}

export type AmbientCrop = {
  x: number
  y: number
  w: number
  h: number
}

export type AmbientVideoRect = {
  x: number
  y: number
  width: number
  height: number
}

export type AmbientDrawContext = {
  clearRect: (x: number, y: number, width: number, height: number) => void
  drawImage: (
    image: CanvasImageSource,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ) => void
  save: () => void
  restore: () => void
  translate: (x: number, y: number) => void
  scale: (x: number, y: number) => void
  fillStyle?: string | CanvasGradient | CanvasPattern
  fillRect?: (x: number, y: number, width: number, height: number) => void
}

export type AmbientBakedCanvas = {
  width: number
  height: number
  /** The `ctx.filter` that, drawn into a canvas of `width` by `height` stretched to the CSS box, matches the CSS filter. */
  filter: string
}

const AREA_SET = new Set<string>(['around', 'sides', 'top-bottom', 'full-page'])
const FILL_SET = new Set<string>(['edge', 'stretch', 'average', 'vivid'])

export const coerceAmbientArea = (value: unknown): AmbientArea =>
  typeof value === 'string' && AREA_SET.has(value) ? value as AmbientArea : AMBIENT_AREA_DEFAULT

export const coerceAmbientSpread = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return AMBIENT_SPREAD_DEFAULT
  return Math.round(Math.min(AMBIENT_SPREAD_MAX, Math.max(AMBIENT_SPREAD_MIN, value)))
}

export const coerceAmbientFillMode = (value: unknown): AmbientFillMode =>
  typeof value === 'string' && FILL_SET.has(value) ? value as AmbientFillMode : AMBIENT_FILL_MODE_DEFAULT

/** Computes halo opacity when ambient lighting is enabled and neither fullscreen, Document PiP, nor reduced-motion is active. */
export const ambientOpacity = ({ enabled, fullscreen, inWindow = false, reducedMotion }: AmbientState) =>
  enabled && !fullscreen && !inWindow && !reducedMotion ? AMBIENT_OPACITY : 0

/** Computes inner matte-bar backdrop opacity once a decoded video frame is ready. */
export const ambientBarOpacity = ({
  enabled,
  fullscreen,
  inWindow = false,
  reducedMotion,
  hasFrame,
  fullPage = false,
}: AmbientBarState) =>
  enabled && !fullscreen && !inWindow && !reducedMotion && !fullPage && hasFrame ? AMBIENT_BAR_OPACITY : 0

/** Writes an ambient filter as a CSS `filter` value scaled by `--mp-unit`. */
export const formatAmbientFilter = ({ blurUnits, saturate, brightness }: AmbientFilter): string =>
  `blur(calc(${blurUnits.toFixed(2)} * var(--mp-unit))) saturate(${saturate}) brightness(${brightness})`

const MASK_AROUND_HORIZONTAL = 'linear-gradient(90deg, transparent 0%, rgba(0, 0, 0, 0.65) 5%, rgba(0, 0, 0, 1) 11%, rgba(0, 0, 0, 1) 89%, rgba(0, 0, 0, 0.65) 95%, transparent 100%)'
const MASK_AROUND_VERTICAL = 'linear-gradient(180deg, transparent 0%, rgba(0, 0, 0, 0.7) 7%, rgba(0, 0, 0, 1) 15%, rgba(0, 0, 0, 1) 82%, rgba(0, 0, 0, 0.65) 92%, transparent 100%)'
const MASK_AROUND = `${MASK_AROUND_HORIZONTAL}, ${MASK_AROUND_VERTICAL}`
const MASK_SIDES_HORIZONTAL = 'linear-gradient(90deg, transparent 0%, rgba(0, 0, 0, 0.55) 14%, rgba(0, 0, 0, 1) 30%, rgba(0, 0, 0, 1) 70%, rgba(0, 0, 0, 0.55) 86%, transparent 100%)'
const MASK_SIDES_VERTICAL = 'linear-gradient(180deg, transparent 0%, rgba(0, 0, 0, 1) 3%, rgba(0, 0, 0, 1) 97%, transparent 100%)'
const MASK_SIDES = `${MASK_SIDES_HORIZONTAL}, ${MASK_SIDES_VERTICAL}`
const MASK_TOP_BOTTOM_VERTICAL = 'linear-gradient(180deg, transparent 0%, rgba(0, 0, 0, 0.72) 8%, rgba(0, 0, 0, 1) 18%, rgba(0, 0, 0, 1) 82%, rgba(0, 0, 0, 0.72) 92%, transparent 100%)'
const MASK_TOP_BOTTOM_HORIZONTAL = 'linear-gradient(90deg, transparent 0%, rgba(0, 0, 0, 1) 2.5%, rgba(0, 0, 0, 1) 97.5%, transparent 100%)'
const MASK_TOP_BOTTOM = `${MASK_TOP_BOTTOM_VERTICAL}, ${MASK_TOP_BOTTOM_HORIZONTAL}`

const unitOffset = (baseUnits: number, scale: number) =>
  baseUnits === 0 ? '0px' : `calc(${(-baseUnits * scale).toFixed(2)} * var(--mp-unit))`

/** Computes CSS positioning, edge-fade mask, filter, and opacity scaling for AmbientGlow. */
export const computeAmbientGlowVars = (
  area: AmbientArea,
  spread: number,
  fillMode: AmbientFillMode,
): AmbientGlowVars => {
  const safeArea = coerceAmbientArea(area)
  const safeSpread = coerceAmbientSpread(spread)
  const safeFill = coerceAmbientFillMode(fillMode)
  const scale = safeSpread / 100

  const baseBlur = 7.6 * (0.65 + 0.35 * scale)
  const blurUnits = Math.min(13.5, Math.max(4.2, safeArea === 'full-page' ? baseBlur * 1.2 : baseBlur))
  const blurBleed = `calc(${(blurUnits * 3).toFixed(2)} * var(--mp-unit))`
  const filterSpec: AmbientFilter = safeFill === 'vivid'
    ? { blurUnits, saturate: 2.2, brightness: 1.16 }
    : safeFill === 'average'
      ? { blurUnits, saturate: 1.45, brightness: 1.05 }
      : safeFill === 'stretch'
        ? { blurUnits, saturate: 1.55, brightness: 1.06 }
        : { blurUnits, saturate: 1.65, brightness: 1.08 }
  const filter = formatAmbientFilter(filterSpec)

  const opacityScale = safeFill === 'vivid'
    ? 1.15
    : safeFill === 'average'
      ? 0.95
      : safeArea === 'full-page'
        ? 0.85
        : 1

  if (safeArea === 'full-page') {
    return {
      position: 'fixed',
      top: '0px',
      right: '0px',
      bottom: '0px',
      left: '0px',
      bleed: blurBleed,
      mask: 'none',
      filter,
      filterSpec,
      opacityScale,
    }
  }

  if (safeArea === 'sides') {
    return {
      position: 'absolute',
      top: '0px',
      right: unitOffset(9.6, scale),
      bottom: '0px',
      left: unitOffset(9.6, scale),
      bleed: blurBleed,
      mask: MASK_SIDES,
      filter,
      filterSpec,
      opacityScale,
    }
  }

  if (safeArea === 'top-bottom') {
    return {
      position: 'absolute',
      top: unitOffset(6.4, scale),
      right: '0px',
      bottom: unitOffset(12.8, scale),
      left: '0px',
      bleed: blurBleed,
      mask: MASK_TOP_BOTTOM,
      filter,
      filterSpec,
      opacityScale,
    }
  }

  return {
    position: 'absolute',
    top: unitOffset(4.8, scale),
    right: unitOffset(6.4, scale),
    bottom: unitOffset(11.2, scale),
    left: unitOffset(6.4, scale),
    bleed: blurBleed,
    mask: MASK_AROUND,
    filter,
    filterSpec,
    opacityScale,
  }
}

/**
 * Crops symmetric encoded black bars (for example 4:3 inside 16:9 or 21:9 letterbox)
 * while leaving asymmetric dark scenes and all-black frames untouched.
 */
export const detectSymmetricBarCrop = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): AmbientCrop => {
  const safeWidth = Math.max(0, width)
  const safeHeight = Math.max(0, height)
  if (safeWidth === 0 || safeHeight === 0 || pixels.length < safeWidth * safeHeight * 4) {
    return { x: 0, y: 0, w: safeWidth, h: safeHeight }
  }

  const colDark = (x: number) => {
    for (let y = 0; y < safeHeight; y += 1) {
      const i = (y * safeWidth + x) * 4
      if (Math.max(pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0) > BLACK_THRESHOLD) return false
    }
    return true
  }

  const rowDark = (y: number) => {
    const rowOffset = y * safeWidth
    for (let x = 0; x < safeWidth; x += 1) {
      const i = (rowOffset + x) * 4
      if (Math.max(pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0) > BLACK_THRESHOLD) return false
    }
    return true
  }

  let left = 0
  while (left < safeWidth && colDark(left)) left += 1
  let right = 0
  while (right < safeWidth && colDark(safeWidth - 1 - right)) right += 1

  let top = 0
  while (top < safeHeight && rowDark(top)) top += 1
  let bottom = 0
  while (bottom < safeHeight && rowDark(safeHeight - 1 - bottom)) bottom += 1

  const colCrop = Math.min(left, right, Math.floor(safeWidth * MAX_CROP_FRACTION))
  const rowCrop = Math.min(top, bottom, Math.floor(safeHeight * MAX_CROP_FRACTION))
  const x = colCrop
  const y = rowCrop
  const w = safeWidth - colCrop * 2
  const h = safeHeight - rowCrop * 2
  if (w <= 0 || h <= 0) return { x: 0, y: 0, w: safeWidth, h: safeHeight }

  let hasSignal = false
  for (let py = y; py < y + h && !hasSignal; py += 1) {
    for (let px = x; px < x + w; px += 1) {
      const i = (py * safeWidth + px) * 4
      if (Math.max(pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0) > SIGNAL_THRESHOLD) {
        hasSignal = true
        break
      }
    }
  }
  return hasSignal ? { x, y, w, h } : { x: 0, y: 0, w: safeWidth, h: safeHeight }
}

/** Computes the `object-fit: contain` sub-rectangle of a video inside a container box. */
export const computeContainedVideoRect = (
  containerWidth: number,
  containerHeight: number,
  videoWidth: number,
  videoHeight: number,
): AmbientVideoRect => {
  const safeCW = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 0
  const safeCH = Number.isFinite(containerHeight) && containerHeight > 0 ? containerHeight : 0
  if (
    safeCW === 0
    || safeCH === 0
    || !Number.isFinite(videoWidth)
    || !Number.isFinite(videoHeight)
    || videoWidth <= 0
    || videoHeight <= 0
  ) {
    return { x: 0, y: 0, width: safeCW, height: safeCH }
  }
  const containerAspect = safeCW / safeCH
  const videoAspect = videoWidth / videoHeight
  if (videoAspect > containerAspect) {
    const height = safeCW / videoAspect
    return { x: 0, y: (safeCH - height) / 2, width: safeCW, height }
  }
  const width = safeCH * videoAspect
  return { x: (safeCW - width) / 2, y: 0, width, height: safeCH }
}

/**
 * Draws the sampled frame at `videoRect` and mirror-extends outer ~8% strips and corner
 * patches out to every canvas border so edge colors sit flush against `<video>` without
 * dark blur borders or interior colors bleeding across letterbox/pillarbox margins.
 */
export const drawEdgeMatchedFrame = (
  ctx: AmbientDrawContext,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  videoRect: AmbientVideoRect,
  crop?: AmbientCrop,
  clear = true,
) => {
  if (clear) ctx.clearRect(0, 0, canvasWidth, canvasHeight)
  if (
    canvasWidth <= 0
    || canvasHeight <= 0
    || sourceWidth <= 0
    || sourceHeight <= 0
    || videoRect.width <= 0
    || videoRect.height <= 0
  ) {
    return
  }

  const sx = crop ? Math.max(0, Math.min(sourceWidth, crop.x)) : 0
  const sy = crop ? Math.max(0, Math.min(sourceHeight, crop.y)) : 0
  const sw = crop ? Math.max(1, Math.min(sourceWidth - sx, crop.w)) : sourceWidth
  const sh = crop ? Math.max(1, Math.min(sourceHeight - sy, crop.h)) : sourceHeight
  const stripW = Math.max(2, Math.min(sw, Math.round(sw * 0.08)))
  const stripH = Math.max(2, Math.min(sh, Math.round(sh * 0.08)))

  const left = Math.max(0, Math.min(canvasWidth, videoRect.x))
  const top = Math.max(0, Math.min(canvasHeight, videoRect.y))
  const right = Math.max(left, Math.min(canvasWidth, videoRect.x + videoRect.width))
  const bottom = Math.max(top, Math.min(canvasHeight, videoRect.y + videoRect.height))
  const dw = right - left
  const dh = bottom - top
  const rw = Math.max(0, canvasWidth - right)
  const bh = Math.max(0, canvasHeight - bottom)

  if (dw > 0 && dh > 0) ctx.drawImage(source, sx, sy, sw, sh, left, top, dw, dh)

  if (left > EDGE_MARGIN_EPSILON && dh > 0) {
    ctx.save()
    ctx.translate(left, 0)
    ctx.scale(-1, 1)
    ctx.drawImage(source, sx, sy, stripW, sh, 0, top, left, dh)
    ctx.restore()
  }

  if (rw > EDGE_MARGIN_EPSILON && dh > 0) {
    ctx.save()
    ctx.translate(canvasWidth, 0)
    ctx.scale(-1, 1)
    ctx.drawImage(source, sx + sw - stripW, sy, stripW, sh, 0, top, rw, dh)
    ctx.restore()
  }

  if (top > EDGE_MARGIN_EPSILON && dw > 0) {
    ctx.save()
    ctx.translate(0, top)
    ctx.scale(1, -1)
    ctx.drawImage(source, sx, sy, sw, stripH, left, 0, dw, top)
    ctx.restore()
  }

  if (bh > EDGE_MARGIN_EPSILON && dw > 0) {
    ctx.save()
    ctx.translate(0, canvasHeight)
    ctx.scale(1, -1)
    ctx.drawImage(source, sx, sy + sh - stripH, sw, stripH, left, 0, dw, bh)
    ctx.restore()
  }

  if (left > EDGE_MARGIN_EPSILON && top > EDGE_MARGIN_EPSILON) {
    ctx.save()
    ctx.translate(left, top)
    ctx.scale(-1, -1)
    ctx.drawImage(source, sx, sy, stripW, stripH, 0, 0, left, top)
    ctx.restore()
  }

  if (rw > EDGE_MARGIN_EPSILON && top > EDGE_MARGIN_EPSILON) {
    ctx.save()
    ctx.translate(canvasWidth, top)
    ctx.scale(-1, -1)
    ctx.drawImage(source, sx + sw - stripW, sy, stripW, stripH, 0, 0, rw, top)
    ctx.restore()
  }

  if (left > EDGE_MARGIN_EPSILON && bh > EDGE_MARGIN_EPSILON) {
    ctx.save()
    ctx.translate(left, canvasHeight)
    ctx.scale(-1, -1)
    ctx.drawImage(source, sx, sy + sh - stripH, stripW, stripH, 0, 0, left, bh)
    ctx.restore()
  }

  if (rw > EDGE_MARGIN_EPSILON && bh > EDGE_MARGIN_EPSILON) {
    ctx.save()
    ctx.translate(canvasWidth, canvasHeight)
    ctx.scale(-1, -1)
    ctx.drawImage(source, sx + sw - stripW, sy + sh - stripH, stripW, stripH, 0, 0, rw, bh)
    ctx.restore()
  }
}

/** Computes the average RGB color across the cropped video frame for solid-fill ambient mode. */
export const computeAverageFrameColor = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  crop?: AmbientCrop,
): string | undefined => {
  const safeWidth = Math.max(0, width)
  const safeHeight = Math.max(0, height)
  if (safeWidth === 0 || safeHeight === 0 || pixels.length < safeWidth * safeHeight * 4) return undefined
  const sx = crop ? Math.max(0, Math.min(safeWidth, Math.floor(crop.x))) : 0
  const sy = crop ? Math.max(0, Math.min(safeHeight, Math.floor(crop.y))) : 0
  const sw = crop ? Math.max(1, Math.min(safeWidth - sx, Math.floor(crop.w))) : safeWidth
  const sh = crop ? Math.max(1, Math.min(safeHeight - sy, Math.floor(crop.h))) : safeHeight
  let rSum = 0
  let gSum = 0
  let bSum = 0
  let count = 0
  for (let py = sy; py < sy + sh; py += 1) {
    const rowOffset = py * safeWidth
    for (let px = sx; px < sx + sw; px += 1) {
      const i = (rowOffset + px) * 4
      rSum += pixels[i] ?? 0
      gSum += pixels[i + 1] ?? 0
      bSum += pixels[i + 2] ?? 0
      count += 1
    }
  }
  if (count === 0) return undefined
  return `rgb(${Math.round(rSum / count)}, ${Math.round(gSum / count)}, ${Math.round(bSum / count)})`
}

/** Computes the share of the newest sample a paint blends in, `dtMs` after the previous paint. */
export const computeAmbientBlendAlpha = (dtMs: number, instant = false): number => {
  if (instant || !Number.isFinite(dtMs) || dtMs >= AMBIENT_SNAP_DT_MS) return 1
  if (dtMs <= 0) return AMBIENT_MIN_BLEND_ALPHA
  return Math.min(1, Math.max(AMBIENT_MIN_BLEND_ALPHA, 1 - Math.exp(-dtMs / AMBIENT_BLEND_TAU_MS)))
}

/**
 * Area-averages cropped video pixels into a coarse color grid and applies a separable
 * [1, 2, 1] smoothing pass so AmbientGlow renders a soft gradient instead of sharp video detail.
 */
export const downsampleForGlow = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  crop?: AmbientCrop,
  outWidth = AMBIENT_GLOW_GRID_WIDTH,
  outHeight = AMBIENT_GLOW_GRID_HEIGHT,
  target?: Uint8ClampedArray,
): Uint8ClampedArray => {
  const gw = Math.max(1, Math.floor(outWidth))
  const gh = Math.max(1, Math.floor(outHeight))
  const out = target && target.length >= gw * gh * 4 ? target : new Uint8ClampedArray(gw * gh * 4)
  const safeWidth = Math.max(0, width)
  const safeHeight = Math.max(0, height)
  if (safeWidth === 0 || safeHeight === 0 || pixels.length < safeWidth * safeHeight * 4) {
    out.fill(0)
    return out
  }

  const sx = crop ? Math.max(0, Math.min(safeWidth - 1, Math.floor(crop.x))) : 0
  const sy = crop ? Math.max(0, Math.min(safeHeight - 1, Math.floor(crop.y))) : 0
  const sw = crop ? Math.max(1, Math.min(safeWidth - sx, Math.floor(crop.w))) : safeWidth
  const sh = crop ? Math.max(1, Math.min(safeHeight - sy, Math.floor(crop.h))) : safeHeight

  const totalCells = gw * gh * 3
  const current = new Float32Array(totalCells)
  const scratchBuf = new Float32Array(totalCells)

  for (let gy = 0; gy < gh; gy += 1) {
    const srcY0 = sy + (gy / gh) * sh
    const srcY1 = sy + ((gy + 1) / gh) * sh
    const pyStart = Math.max(sy, Math.floor(srcY0))
    const pyEnd = Math.min(sy + sh - 1, Math.floor(srcY1 - 1e-6))

    for (let gx = 0; gx < gw; gx += 1) {
      const srcX0 = sx + (gx / gw) * sw
      const srcX1 = sx + ((gx + 1) / gw) * sw
      const pxStart = Math.max(sx, Math.floor(srcX0))
      const pxEnd = Math.min(sx + sw - 1, Math.floor(srcX1 - 1e-6))

      let rSum = 0
      let gSum = 0
      let bSum = 0
      let weightSum = 0

      for (let py = pyStart; py <= pyEnd; py += 1) {
        const wy = Math.min(py + 1, srcY1) - Math.max(py, srcY0)
        if (wy <= 0) continue
        const rowOffset = py * safeWidth
        for (let px = pxStart; px <= pxEnd; px += 1) {
          const wx = Math.min(px + 1, srcX1) - Math.max(px, srcX0)
          if (wx <= 0) continue
          const w = wx * wy
          const i = (rowOffset + px) * 4
          rSum += (pixels[i] ?? 0) * w
          gSum += (pixels[i + 1] ?? 0) * w
          bSum += (pixels[i + 2] ?? 0) * w
          weightSum += w
        }
      }

      const dst = (gy * gw + gx) * 3
      const inv = weightSum > 0 ? 1 / weightSum : 0
      current[dst] = rSum * inv
      current[dst + 1] = gSum * inv
      current[dst + 2] = bSum * inv
    }
  }

  for (let pass = 0; pass < 2; pass += 1) {
    for (let gy = 0; gy < gh; gy += 1) {
      for (let gx = 0; gx < gw; gx += 1) {
        const c = (gy * gw + gx) * 3
        if (gw === 1) {
          scratchBuf[c] = current[c]!
          scratchBuf[c + 1] = current[c + 1]!
          scratchBuf[c + 2] = current[c + 2]!
          continue
        }
        if (gx === 0 || gx === gw - 1) {
          const n = (gy * gw + (gx === 0 ? 1 : gw - 2)) * 3
          scratchBuf[c] = (current[c]! * 2 + current[n]!) / 3
          scratchBuf[c + 1] = (current[c + 1]! * 2 + current[n + 1]!) / 3
          scratchBuf[c + 2] = (current[c + 2]! * 2 + current[n + 2]!) / 3
          continue
        }
        const l = (gy * gw + gx - 1) * 3
        const r = (gy * gw + gx + 1) * 3
        scratchBuf[c] = (current[l]! + current[c]! * 2 + current[r]!) * 0.25
        scratchBuf[c + 1] = (current[l + 1]! + current[c + 1]! * 2 + current[r + 1]!) * 0.25
        scratchBuf[c + 2] = (current[l + 2]! + current[c + 2]! * 2 + current[r + 2]!) * 0.25
      }
    }

    for (let gy = 0; gy < gh; gy += 1) {
      const cRow = gy * gw
      for (let gx = 0; gx < gw; gx += 1) {
        const c = (cRow + gx) * 3
        if (gh === 1) {
          current[c] = scratchBuf[c]!
          current[c + 1] = scratchBuf[c + 1]!
          current[c + 2] = scratchBuf[c + 2]!
          continue
        }
        if (gy === 0 || gy === gh - 1) {
          const n = ((gy === 0 ? 1 : gh - 2) * gw + gx) * 3
          current[c] = (scratchBuf[c]! * 2 + scratchBuf[n]!) / 3
          current[c + 1] = (scratchBuf[c + 1]! * 2 + scratchBuf[n + 1]!) / 3
          current[c + 2] = (scratchBuf[c + 2]! * 2 + scratchBuf[n + 2]!) / 3
          continue
        }
        const t = ((gy - 1) * gw + gx) * 3
        const b = ((gy + 1) * gw + gx) * 3
        current[c] = (scratchBuf[t]! + scratchBuf[c]! * 2 + scratchBuf[b]!) * 0.25
        current[c + 1] = (scratchBuf[t + 1]! + scratchBuf[c + 1]! * 2 + scratchBuf[b + 1]!) * 0.25
        current[c + 2] = (scratchBuf[t + 2]! + scratchBuf[c + 2]! * 2 + scratchBuf[b + 2]!) * 0.25
      }
    }
  }

  for (let i = 0; i < gw * gh; i += 1) {
    const srcIdx = i * 3
    const dstIdx = i * 4
    out[dstIdx] = Math.round(current[srcIdx]!)
    out[dstIdx + 1] = Math.round(current[srcIdx + 1]!)
    out[dstIdx + 2] = Math.round(current[srcIdx + 2]!)
    out[dstIdx + 3] = 255
  }

  return out
}

/** Draws an ambient frame using edge matching, full-frame stretch, or averaged solid color. */
export const drawAmbientFrame = (
  ctx: AmbientDrawContext,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  videoRect: AmbientVideoRect,
  crop: AmbientCrop | undefined,
  fillMode: AmbientFillMode,
  averageColor: string | undefined,
  clear = true,
  seamlessPasses?: number,
) => {
  if (fillMode === 'average' && averageColor && ctx.fillRect) {
    if (clear) ctx.clearRect(0, 0, canvasWidth, canvasHeight)
    if (canvasWidth <= 0 || canvasHeight <= 0) return
    ctx.fillStyle = averageColor
    ctx.fillRect(0, 0, canvasWidth, canvasHeight)
    return
  }
  if (fillMode === 'stretch') {
    if (clear) ctx.clearRect(0, 0, canvasWidth, canvasHeight)
    if (canvasWidth <= 0 || canvasHeight <= 0 || sourceWidth <= 0 || sourceHeight <= 0) return
    const sx = crop ? Math.max(0, Math.min(sourceWidth, crop.x)) : 0
    const sy = crop ? Math.max(0, Math.min(sourceHeight, crop.y)) : 0
    const sw = crop ? Math.max(1, Math.min(sourceWidth - sx, crop.w)) : sourceWidth
    const sh = crop ? Math.max(1, Math.min(sourceHeight - sy, crop.h)) : sourceHeight
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvasWidth, canvasHeight)
    return
  }
  if (clear) ctx.clearRect(0, 0, canvasWidth, canvasHeight)
  // Unbaked WebKit paths draw 4 passes over fractional seams so antialiased edge joins stay >99% opaque.
  const passes = seamlessPasses ?? (clear ? 4 : 1)
  for (let pass = 0; pass < passes; pass += 1) {
    drawEdgeMatchedFrame(ctx, source, sourceWidth, sourceHeight, canvasWidth, canvasHeight, videoRect, crop, false)
  }
}

let canvasFilterSupport: boolean | undefined

/** Whether 2D canvases support `ctx.filter` so blur can bake into a small canvas instead of CSS blur. */
export const supportsCanvasFilter = (): boolean => {
  canvasFilterSupport ??= typeof CanvasRenderingContext2D !== 'undefined' && 'filter' in CanvasRenderingContext2D.prototype
  return canvasFilterSupport
}

/**
 * Sizes a baked canvas shown at `cssWidth` by `cssHeight` so `filter`'s blur covers
 * about `AMBIENT_BAKED_BLUR_PX` pixels cleanly without software GPU overload.
 */
export const computeAmbientBakedCanvas = (
  cssWidth: number,
  cssHeight: number,
  filter: AmbientFilter,
  unitPx: number,
): AmbientBakedCanvas => {
  const safeWidth = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : 0
  const safeHeight = Number.isFinite(cssHeight) && cssHeight > 0 ? cssHeight : 0
  const blurPx = Math.max(0, filter.blurUnits * unitPx)
  const scale = Math.max(1, blurPx / AMBIENT_BAKED_BLUR_PX)
  const width = Math.max(1, Math.round(safeWidth / scale))
  const height = Math.max(1, Math.round(safeHeight / scale))
  const blur = safeWidth > 0 ? blurPx * width / safeWidth : blurPx / scale
  return {
    width,
    height,
    filter: `blur(${blur.toFixed(2)}px) saturate(${filter.saturate}) brightness(${filter.brightness})`,
  }
}

type CanvasTarget = {
  canvas: HTMLCanvasElement
  source: HTMLCanvasElement
  kind: 'glow' | 'bars'
  fillMode: AmbientFillMode
  filter: AmbientFilter
  bakedFilter: string
  seeded: boolean
  rectDirty: boolean
  cachedRect?: AmbientVideoRect
  measuredKey: string
  lastRectKey: string
  lastFillMode?: AmbientFillMode
  visible: boolean
  covered: boolean
}

type VideoSampler = {
  targets: Set<CanvasTarget>
  hasSample: () => boolean
  hasAverageColor: () => boolean
  sample: (instant: boolean) => void
  drawTarget: (target: CanvasTarget, instant: boolean, alpha: number) => void
  redrawOnScroll: (target: CanvasTarget) => void
  revive: (target: CanvasTarget, change: () => void) => void
  destroy: () => void
}

const samplers = new WeakMap<HTMLVideoElement, VideoSampler>()

const elementUnitPx = (element: Element) => {
  const view = element.ownerDocument.defaultView ?? window
  const raw = Number.parseFloat(view.getComputedStyle(element).getPropertyValue('--mp-unit'))
  return Number.isFinite(raw) && raw > 0 ? raw : 10
}

const measureTarget = (video: HTMLVideoElement, target: CanvasTarget, resizeBaked = true) => {
  const { canvas, source } = target
  const cRect = canvas.getBoundingClientRect()
  const vRect = video.getBoundingClientRect()
  const size = videoSize(video)
  const measurable = cRect.width > 0 && cRect.height > 0 && vRect.width > 0 && vRect.height > 0
  const contained = computeContainedVideoRect(vRect.width, vRect.height, size.width, size.height)
  const rect = measurable
    ? {
        x: (vRect.left + contained.x - cRect.left) * source.width / cRect.width,
        y: (vRect.top + contained.y - cRect.top) * source.height / cRect.height,
        width: contained.width * source.width / cRect.width,
        height: contained.height * source.height / cRect.height,
      }
    : computeContainedVideoRect(source.width, source.height, size.width, size.height)
  target.cachedRect = rect
  target.measuredKey = `${rect.x.toFixed(2)},${rect.y.toFixed(2)},${rect.width.toFixed(2)},${rect.height.toFixed(2)}`
  target.rectDirty = false

  const box = target.kind === 'bars' ? canvas.parentElement?.getBoundingClientRect() : undefined
  target.covered = Boolean(
    measurable && box && box.width > 0 && box.height > 0
    && vRect.left + contained.x <= box.left + 1
    && vRect.top + contained.y <= box.top + 1
    && vRect.left + contained.x + contained.width >= box.right - 1
    && vRect.top + contained.y + contained.height >= box.bottom - 1,
  )

  if (source === canvas || !resizeBaked) return
  const baked = computeAmbientBakedCanvas(cRect.width, cRect.height, target.filter, elementUnitPx(canvas))
  if (canvas.width !== baked.width) canvas.width = baked.width
  if (canvas.height !== baked.height) canvas.height = baked.height
  target.bakedFilter = baked.filter
  if (canvas.dataset.ambientBakedFilter !== baked.filter) canvas.dataset.ambientBakedFilter = baked.filter
}

const presentTarget = (target: CanvasTarget) => {
  const { canvas, source } = target
  if (source === canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.filter = target.bakedFilter
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  ctx.filter = 'none'
}

const isLive = (target: CanvasTarget) => target.visible && !target.covered

const maxChannelDelta = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
  let max = 0
  for (let i = 0; i < a.length; i += 4) {
    max = Math.max(max, Math.abs(a[i]! - b[i]!), Math.abs(a[i + 1]! - b[i + 1]!), Math.abs(a[i + 2]! - b[i + 2]!))
  }
  return max
}

const createVideoSampler = (video: HTMLVideoElement): VideoSampler => {
  const doc = video.ownerDocument
  const createScratch = () => {
    const canvas = doc.createElement('canvas')
    canvas.width = AMBIENT_SAMPLE_WIDTH
    canvas.height = AMBIENT_SAMPLE_HEIGHT
    return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: false }) }
  }
  let { canvas: scratch, ctx: scratchCtx } = createScratch()

  const glowCanvas = doc.createElement('canvas')
  glowCanvas.width = AMBIENT_GLOW_GRID_WIDTH
  glowCanvas.height = AMBIENT_GLOW_GRID_HEIGHT
  const glowCtx = glowCanvas.getContext('2d')
  const glowImageData = glowCtx ? new ImageData(AMBIENT_GLOW_GRID_WIDTH, AMBIENT_GLOW_GRID_HEIGHT) : null
  const previousPixels = new Uint8ClampedArray(AMBIENT_SAMPLE_WIDTH * AMBIENT_SAMPLE_HEIGHT * 4)

  const targets = new Set<CanvasTarget>()
  let lastCrop: AmbientCrop = { x: 0, y: 0, w: AMBIENT_SAMPLE_WIDTH, h: AMBIENT_SAMPLE_HEIGHT }
  let lastAverageColor: string | undefined
  let readbackBlocked = false
  let hasSample = false
  let frameId = 0
  let vfcId = 0
  let easeId = 0
  let lastSampled = Number.NEGATIVE_INFINITY
  let lastReadbackAt = Number.NEGATIVE_INFINITY
  let lastFrameKey: number | undefined
  let lastPainted = 0
  let sampleSeq = 0
  let captureInFlight = false
  let destroyed = false
  let pendingLevels = 0

  const anyLive = () => {
    for (const target of targets) if (isLive(target)) return true
    return false
  }

  const anyBaked = () => {
    for (const target of targets) if (target.source !== target.canvas) return true
    return false
  }

  const drawTarget = (target: CanvasTarget, instant: boolean, alpha: number) => {
    if (!hasSample) return
    if (target.rectDirty || !target.cachedRect) measureTarget(video, target)
    if (!isLive(target)) {
      target.seeded = false
      return
    }
    const ctx = target.source.getContext('2d')
    const rect = target.cachedRect
    if (!ctx || !rect) return
    const key = target.measuredKey
    const snap = instant || !target.seeded || target.lastRectKey !== key || target.lastFillMode !== target.fillMode || alpha >= 1
    const previousAlpha = ctx.globalAlpha
    ctx.globalAlpha = snap ? 1 : alpha
    const { width, height } = target.source
    const seamlessPasses = target.source !== target.canvas ? 1 : undefined
    if (target.kind === 'glow') {
      drawAmbientFrame(ctx, glowCanvas, AMBIENT_GLOW_GRID_WIDTH, AMBIENT_GLOW_GRID_HEIGHT, width, height, rect, undefined, target.fillMode, lastAverageColor, snap, seamlessPasses)
    } else {
      drawAmbientFrame(ctx, scratch, AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT, width, height, rect, lastCrop, target.fillMode, lastAverageColor, snap, seamlessPasses)
    }
    ctx.globalAlpha = previousAlpha
    target.seeded = true
    target.lastRectKey = key
    target.lastFillMode = target.fillMode
    presentTarget(target)
  }

  const paintTargets = (instant: boolean, now: number) => {
    const alpha = computeAmbientBlendAlpha(lastPainted > 0 ? now - lastPainted : Number.POSITIVE_INFINITY, instant)
    for (const target of targets) drawTarget(target, instant, alpha)
    lastPainted = now
    pendingLevels = alpha >= 1 ? 0 : pendingLevels * (1 - alpha)
  }

  const paintInterval = () => anyBaked() ? AMBIENT_PAINT_INTERVAL_MS : AMBIENT_INTERVAL_MS

  const playing = () => !video.paused && !video.ended && doc.visibilityState === 'visible'

  const ease = (now: number) => {
    easeId = 0
    if (!playing() || !anyLive()) return
    if (now - lastPainted >= 2 * paintInterval()) paintTargets(false, now)
    scheduleEase()
  }

  const scheduleEase = () => {
    if (easeId === 0 && pendingLevels >= AMBIENT_SETTLED_LEVELS) easeId = requestAnimationFrame(ease)
  }

  const processScratchFrame = (instant: boolean, now: number) => {
    let crop = lastCrop
    let averageColor = lastAverageColor
    let delta = 0
    const needsAverage = [...targets].some((target) => target.fillMode === 'average')
    const readbackInterval = pendingLevels < AMBIENT_SETTLED_LEVELS ? AMBIENT_READBACK_SETTLED_MS : AMBIENT_READBACK_ACTIVE_MS
    const shouldReadback = !readbackBlocked && (!hasSample || instant || (needsAverage && lastAverageColor === undefined) || (now - lastReadbackAt >= readbackInterval))
    if (shouldReadback) {
      lastReadbackAt = now
      delta = 255
      try {
        const data = scratchCtx!.getImageData(0, 0, AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT).data
        crop = detectSymmetricBarCrop(data, AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT)
        if (needsAverage) {
          averageColor = computeAverageFrameColor(data, AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT, crop)
        }
        if (glowCtx && glowImageData) {
          downsampleForGlow(data, AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT, crop, AMBIENT_GLOW_GRID_WIDTH, AMBIENT_GLOW_GRID_HEIGHT, glowImageData.data)
          glowCtx.putImageData(glowImageData, 0, 0)
        }
        const sameCrop = crop.x === lastCrop.x && crop.y === lastCrop.y && crop.w === lastCrop.w && crop.h === lastCrop.h
        if (hasSample && sameCrop) delta = maxChannelDelta(data, previousPixels)
        previousPixels.set(data)
      } catch {
        // Cross-origin readback blocked; stop retrying getImageData for this source and fall back to canvas draw.
        readbackBlocked = true
      }
    }
    if (readbackBlocked) {
      delta = 255
      if (glowCtx) {
        glowCtx.clearRect(0, 0, AMBIENT_GLOW_GRID_WIDTH, AMBIENT_GLOW_GRID_HEIGHT)
        glowCtx.drawImage(scratch, crop.x, crop.y, crop.w, crop.h, 0, 0, AMBIENT_GLOW_GRID_WIDTH, AMBIENT_GLOW_GRID_HEIGHT)
      }
    }
    lastCrop = crop
    lastAverageColor = averageColor
    hasSample = true
    lastSampled = now
    if (instant) {
      paintTargets(true, now)
      return
    }
    if (!shouldReadback && pendingLevels >= AMBIENT_SETTLED_LEVELS) {
      pendingLevels = Math.max(pendingLevels, AMBIENT_SETTLED_LEVELS * 4)
    }
    if (delta > 0 && pendingLevels < AMBIENT_SETTLED_LEVELS) lastPainted = Math.max(lastPainted, now - paintInterval())
    if (delta > 0) pendingLevels = Math.min(255, pendingLevels + delta)
    if (pendingLevels >= AMBIENT_SETTLED_LEVELS) paintTargets(false, now)
    scheduleEase()
  }

  const sample = (instant: boolean, now = performance.now()) => {
    const activeScratch = scratchCtx
    if (destroyed || !activeScratch || !hasVideoFrame(video)) return
    if (!instant && !anyLive()) return
    const drawSync = () => {
      sampleSeq += 1
      activeScratch.drawImage(softwareSurfaces.get(video) ?? video, 0, 0, AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT)
      processScratchFrame(instant, now)
    }
    if (instant || softwareSurfaces.has(video) || typeof createImageBitmap !== 'function') {
      try {
        drawSync()
      } catch {
        // Ignore transient frame-read errors before the first decoded frame.
      }
      return
    }
    if (captureInFlight) return
    captureInFlight = true
    lastSampled = now
    const seq = ++sampleSeq
    void createImageBitmap(video, {
      resizeWidth: AMBIENT_SAMPLE_WIDTH,
      resizeHeight: AMBIENT_SAMPLE_HEIGHT,
      resizeQuality: 'low',
    })
      .then(
        (bitmap) => {
          captureInFlight = false
          try {
            if (destroyed || seq !== sampleSeq) return
            if (!scratchCtx || !anyLive() || !hasVideoFrame(video)) return
            scratchCtx.clearRect(0, 0, AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT)
            scratchCtx.drawImage(bitmap, 0, 0, AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT)
            processScratchFrame(false, performance.now())
          } catch {
            // Ignore transient frame-read errors once bitmap capture succeeded.
          } finally {
            bitmap.close()
          }
        },
        () => {
          captureInFlight = false
          if (destroyed || seq !== sampleSeq) return
          try {
            drawSync()
          } catch {
            // Ignore transient frame-read errors before the first decoded frame.
          }
        },
      )
  }

  const cancelLoop = () => {
    if (frameId !== 0) {
      cancelAnimationFrame(frameId)
      frameId = 0
    }
    if (vfcId !== 0 && typeof video.cancelVideoFrameCallback === 'function') {
      video.cancelVideoFrameCallback(vfcId)
      vfcId = 0
    }
    if (easeId !== 0) {
      cancelAnimationFrame(easeId)
      easeId = 0
    }
  }

  const tick = (now: number, frameKey: number) => {
    if (!playing()) return
    if (anyLive()) {
      if (now - lastSampled >= AMBIENT_INTERVAL_MS - 5 && frameKey !== lastFrameKey) {
        lastFrameKey = frameKey
        sample(false, now)
      } else if (pendingLevels >= AMBIENT_SETTLED_LEVELS && now - lastPainted >= AMBIENT_PAINT_INTERVAL_MS && anyBaked()) {
        paintTargets(false, now)
      }
    }
    scheduleNext()
  }

  const scheduleNext = () => {
    if (!playing() || softwareSurfaces.has(video)) return
    if (typeof video.requestVideoFrameCallback === 'function') {
      vfcId = video.requestVideoFrameCallback((now, metadata) => {
        vfcId = 0
        tick(now, metadata.presentedFrames)
      })
      return
    }
    frameId = requestAnimationFrame((now) => {
      frameId = 0
      tick(now, video.currentTime)
    })
  }

  const onResize = () => {
    for (const target of targets) target.rectDirty = true
    sample(true)
  }

  const syncPlayback = () => {
    sample(true)
    cancelLoop()
    scheduleNext()
  }

  const onSeeked = () => sample(true)
  const onSoftwareFrame = () => {
    if (video.paused || !hasSample) sample(true)
    else tick(performance.now(), video.currentTime)
  }

  const onEmptied = () => {
    if (readbackBlocked) {
      const fresh = createScratch()
      scratch = fresh.canvas
      scratchCtx = fresh.ctx
    }
    readbackBlocked = false
    lastAverageColor = undefined
    hasSample = false
  }

  const revive = (target: CanvasTarget, change: () => void) => {
    const current = hasSample && (video.paused || anyLive())
    change()
    if (current) drawTarget(target, true, 1)
    else if (target.visible) sample(true)
  }

  const redrawOnScroll = (target: CanvasTarget) => {
    if (!hasSample || !target.visible) return
    const prevKey = target.measuredKey
    const prevSeeded = target.seeded
    const needsBakeResize = target.source !== target.canvas && target.canvas.dataset.ambientBakedFilter === undefined
    measureTarget(video, target, needsBakeResize)
    if (!isLive(target)) {
      target.seeded = false
      return
    }
    if (prevSeeded && prevKey === target.measuredKey) return
    drawTarget(target, true, 1)
  }

  video.addEventListener('loadedmetadata', syncPlayback)
  video.addEventListener('loadeddata', syncPlayback)
  video.addEventListener('resize', onResize)
  video.addEventListener('playing', syncPlayback)
  video.addEventListener('seeked', onSeeked)
  video.addEventListener(softwareFrame, onSoftwareFrame)
  video.addEventListener('emptied', onEmptied)
  video.addEventListener('play', syncPlayback)
  video.addEventListener('pause', syncPlayback)
  doc.addEventListener('visibilitychange', syncPlayback)
  syncPlayback()

  return {
    targets,
    hasSample: () => hasSample,
    hasAverageColor: () => lastAverageColor !== undefined,
    sample: (instant) => sample(instant),
    drawTarget,
    redrawOnScroll,
    revive,
    destroy: () => {
      destroyed = true
      cancelLoop()
      video.removeEventListener('loadedmetadata', syncPlayback)
      video.removeEventListener('loadeddata', syncPlayback)
      video.removeEventListener('resize', onResize)
      video.removeEventListener('playing', syncPlayback)
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener(softwareFrame, onSoftwareFrame)
      video.removeEventListener('emptied', onEmptied)
      video.removeEventListener('play', syncPlayback)
      video.removeEventListener('pause', syncPlayback)
      doc.removeEventListener('visibilitychange', syncPlayback)
    },
  }
}

/** Subscribes a glow or inner-bar canvas to smoothed, throttled samples from `video`. */
export const subscribeAmbientVideo = (
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  kind: 'glow' | 'bars',
  fillMode: AmbientFillMode,
  filter: AmbientFilter,
  trackViewportScroll = false,
): (() => void) => {
  let sampler = samplers.get(video)
  if (!sampler) {
    sampler = createVideoSampler(video)
    samplers.set(video, sampler)
  }
  const doc = canvas.ownerDocument
  const view = doc.defaultView ?? window
  const source = supportsCanvasFilter() ? doc.createElement('canvas') : canvas
  if (source !== canvas) {
    source.width = AMBIENT_SAMPLE_WIDTH
    source.height = AMBIENT_SAMPLE_HEIGHT
  }
  const target: CanvasTarget = {
    canvas,
    source,
    kind,
    fillMode,
    filter,
    bakedFilter: 'none',
    seeded: false,
    rectDirty: true,
    measuredKey: '',
    lastRectKey: '',
    visible: true,
    covered: false,
  }
  sampler.targets.add(target)
  if (sampler.hasSample() && (fillMode !== 'average' || sampler.hasAverageColor())) sampler.drawTarget(target, true, 1)
  else sampler.sample(true)
  const markDirtyAndRedraw = () => sampler?.revive(target, () => {
    target.rectDirty = true
  })
  let initialObserve = true
  const observer = typeof view.ResizeObserver === 'function'
    ? new view.ResizeObserver(() => {
        if (initialObserve) {
          initialObserve = false
          return
        }
        markDirtyAndRedraw()
      })
    : undefined
  observer?.observe(video)
  observer?.observe(canvas)
  if (canvas.parentElement) observer?.observe(canvas.parentElement)
  const visibility = typeof view.IntersectionObserver === 'function'
    ? new view.IntersectionObserver((entries) => {
        const entry = entries[entries.length - 1]
        if (!entry || entry.isIntersecting === target.visible) return
        if (!entry.isIntersecting) {
          target.visible = false
          return
        }
        sampler?.revive(target, () => {
          target.visible = true
        })
      })
    : undefined
  visibility?.observe(canvas)
  view.addEventListener('resize', markDirtyAndRedraw)
  doc.addEventListener('fullscreenchange', markDirtyAndRedraw)
  doc.addEventListener('webkitfullscreenchange', markDirtyAndRedraw)
  let scrollFrame = 0
  const onScroll = () => {
    target.rectDirty = true
    if (scrollFrame !== 0) return
    scrollFrame = view.requestAnimationFrame(() => {
      scrollFrame = 0
      sampler?.redrawOnScroll(target)
    })
  }
  if (trackViewportScroll) view.addEventListener('scroll', onScroll, { passive: true })
  return () => {
    observer?.disconnect()
    visibility?.disconnect()
    view.removeEventListener('resize', markDirtyAndRedraw)
    doc.removeEventListener('fullscreenchange', markDirtyAndRedraw)
    doc.removeEventListener('webkitfullscreenchange', markDirtyAndRedraw)
    if (trackViewportScroll) view.removeEventListener('scroll', onScroll)
    if (scrollFrame !== 0) view.cancelAnimationFrame(scrollFrame)
    sampler.targets.delete(target)
    if (sampler.targets.size === 0) {
      sampler.destroy()
      if (samplers.get(video) === sampler) samplers.delete(video)
    }
  }
}
