import type { AmbientFillMode, AmbientFilter } from './options.js'

export const AMBIENT_SAMPLE_WIDTH = 32
export const AMBIENT_SAMPLE_HEIGHT = 18
export const AMBIENT_GLOW_GRID_WIDTH = 8
export const AMBIENT_GLOW_GRID_HEIGHT = 5
/**
 * Target interval between samples. Reading every frame cost 78 ms per second of main-thread time at 1080p
 * in Chrome 159 on Metal. Software GPUs also benefit from baking the blur into a small backing store.
 */
export const AMBIENT_INTERVAL_MS = 100
/** How often a baked glow repaints between two samples while it eases toward the newest one. */
export const AMBIENT_PAINT_INTERVAL_MS = 30
export const AMBIENT_BLEND_TAU_MS = 45
export const AMBIENT_MIN_BLEND_ALPHA = 0.2
export const AMBIENT_FULL_PAGE_BLEND_TAU_MS = 150
export const AMBIENT_FULL_PAGE_MIN_BLEND_ALPHA = 0.08
export const AMBIENT_SNAP_DT_MS = 250
/** Below this many 8-bit levels between the painted glow and the newest sample, the glow stops repainting. */
export const AMBIENT_SETTLED_LEVELS = 2
/** Consecutive readbacks required before tightening or relaxing symmetric bar crop so dark-edge jitter cannot chatter. */
export const AMBIENT_CROP_CONFIRM_READBACKS = 4
export const AMBIENT_CROP_RELAX_READBACKS = 2
/** The blur, in canvas pixels, a baked canvas is sized for: a few pixels keeps the stretched result free of banding. */
export const AMBIENT_BAKED_BLUR_PX = 4

const BLACK_THRESHOLD = 28
const SIGNAL_THRESHOLD = 36
const MAX_CROP_FRACTION = 0.2
const EDGE_MARGIN_EPSILON = 0.05

/** Visible rectangle in source pixels after symmetric bar detection. */
export type AmbientCrop = {
  x: number
  y: number
  w: number
  h: number
}

/** Last confirmed crop and the run of matching candidate readbacks. */
export type AmbientCropState = {
  crop: AmbientCrop
  candidate?: AmbientCrop
  streak: number
}

/** Returns true when two symmetric bar crops have identical bounds. */
export const sameAmbientCrop = (a: AmbientCrop, b: AmbientCrop): boolean =>
  a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h

/** Returns true when the sampled frame contains any pixel brighter than the black-bar signal floor. */
export const hasAmbientFrameSignal = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): boolean => {
  const safeWidth = Math.max(0, width)
  const safeHeight = Math.max(0, height)
  if (safeWidth === 0 || safeHeight === 0 || pixels.length < safeWidth * safeHeight * 4) return false
  const total = safeWidth * safeHeight * 4
  for (let i = 0; i < total; i += 4) {
    if (Math.max(pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0) > SIGNAL_THRESHOLD) return true
  }
  return false
}

/**
 * Stabilizes detected bar crops across readbacks so dark shadows hovering near `BLACK_THRESHOLD`
 * cannot flip mirrored edge strips up and down between samples.
 */
export const nextStabilizedAmbientCrop = (
  state: AmbientCropState,
  detected: AmbientCrop,
  options?: { instant?: boolean, hasSignal?: boolean },
): AmbientCropState => {
  if (options?.instant) return { crop: detected, candidate: undefined, streak: 0 }
  if (options?.hasSignal === false) return { crop: state.crop, candidate: undefined, streak: 0 }
  if (sameAmbientCrop(detected, state.crop)) return { crop: state.crop, candidate: undefined, streak: 0 }
  const streak = state.candidate && sameAmbientCrop(detected, state.candidate) ? state.streak + 1 : 1
  const relaxing = detected.w >= state.crop.w && detected.h >= state.crop.h && (detected.w > state.crop.w || detected.h > state.crop.h)
  const required = relaxing ? AMBIENT_CROP_RELAX_READBACKS : AMBIENT_CROP_CONFIRM_READBACKS
  if (streak >= required) return { crop: detected, candidate: undefined, streak: 0 }
  return { crop: state.crop, candidate: detected, streak }
}

/** Contained picture bounds in the target canvas coordinate system. */
export type AmbientVideoRect = {
  x: number
  y: number
  width: number
  height: number
}

/** Subset of the 2D canvas interface used by the frame drawing helpers. */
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

/**
 * Computes the share of the newest sample a paint blends in, `dtMs` after the previous paint. Painting every frame
 * (a baked glow) eases a scene cut over about 100 ms, painting only at each sample (a CSS blurred glow) covers most
 * of it in the first step.
 */
export const computeAmbientBlendAlpha = (
  dtMs: number,
  instant = false,
  tauMs = AMBIENT_BLEND_TAU_MS,
  minAlpha = AMBIENT_MIN_BLEND_ALPHA,
): number => {
  if (instant || !Number.isFinite(dtMs)) return 1
  if (tauMs === AMBIENT_BLEND_TAU_MS && dtMs >= AMBIENT_SNAP_DT_MS) return 1
  if (dtMs <= 0) return minAlpha
  return Math.min(1, Math.max(minAlpha, 1 - Math.exp(-dtMs / tauMs)))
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
  // WebKit 26.5 leaves fractional corners 70% opaque. Four passes lift them above 99% to avoid a dark seam.
  const passes = seamlessPasses ?? (clear ? 4 : 1)
  for (let pass = 0; pass < passes; pass += 1) {
    drawEdgeMatchedFrame(ctx, source, sourceWidth, sourceHeight, canvasWidth, canvasHeight, videoRect, crop, false)
  }
}

let canvasFilterSupport: boolean | undefined

/**
 * Whether 2D canvases apply `ctx.filter`, so the glow's blur can be baked into a small canvas instead of a CSS
 * filter. WebKit 26.5 has none (2026-12-01) and keeps the CSS filter.
 */
export const supportsCanvasFilter = (): boolean => {
  canvasFilterSupport ??= typeof CanvasRenderingContext2D !== 'undefined' && 'filter' in CanvasRenderingContext2D.prototype
  return canvasFilterSupport
}

/**
 * WebKit/Safari leaks roughly one IOSurface per `createImageBitmap(video)` call, whereas synchronous
 * `drawImage(video)` into the 32x18 scratch canvas stays flat and faster on WebKit.
 */
export const shouldUseImageBitmapSampling = (
  userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent,
): boolean => {
  if (typeof createImageBitmap !== 'function') return false
  const isWebKit = /AppleWebKit\//i.test(userAgent) && !/Chrome\/|Chromium\//i.test(userAgent)
  return !isWebKit
}

/** Backing-store dimensions and blur for a CSS-sized canvas. */
export type AmbientBakedCanvas = {
  width: number
  height: number
  /** The `ctx.filter` that, drawn into a canvas of `width` by `height` stretched to the CSS box, matches the CSS filter. */
  filter: string
}

/**
 * Sizes a canvas shown at `cssWidth` by `cssHeight` so `filter`'s blur covers about `AMBIENT_BAKED_BLUR_PX` of its
 * pixels. With a software GPU (Chrome's headless shell, 1080p25 video), the CSS blur of 38 to 135 px kept the GPU
 * process at 99.6% and dropped 91 of 751 frames, and still 66 to 74 with the video sampled 10 times a second, baked
 * into a small canvas it took 30% and dropped none.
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
