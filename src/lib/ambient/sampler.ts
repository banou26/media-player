import type { AmbientCrop, AmbientCropState, AmbientVideoRect } from './frames.js'
import type { AmbientFillMode, AmbientFilter, AmbientUnit } from './options.js'

import {
  AMBIENT_FULL_PAGE_BLEND_TAU_MS,
  AMBIENT_FULL_PAGE_MIN_BLEND_ALPHA,
  AMBIENT_GLOW_GRID_HEIGHT,
  AMBIENT_GLOW_GRID_WIDTH,
  AMBIENT_INTERVAL_MS,
  AMBIENT_PAINT_INTERVAL_MS,
  AMBIENT_SAMPLE_HEIGHT,
  AMBIENT_SAMPLE_WIDTH,
  AMBIENT_SETTLED_LEVELS,
  computeAmbientBakedCanvas,
  computeAmbientBlendAlpha,
  computeAverageFrameColor,
  computeContainedVideoRect,
  detectSymmetricBarCrop,
  drawAmbientFrame,
  hasAmbientFrameSignal,
  nextStabilizedAmbientCrop,
  sameAmbientCrop,
  shouldUseImageBitmapSampling,
  supportsCanvasFilter,
} from './frames.js'
import { createLayout } from './options.js'

/** Resolve the current decoded surface per frame. Returning undefined resumes native video sampling. */
export type AmbientCanvasSource = {
  get: (video: HTMLVideoElement) => HTMLCanvasElement | undefined
  /** Event dispatched on the video after the decoder paints the canvas, including paused seeks. */
  frameEvent: string
}

/** For a page that turns or mirrors its video with a CSS transform, so the glow has the colors where the viewer sees them. */
export type AmbientOrientation = {
  /** `turn` is 0, 90, 180 or 270 degrees clockwise on screen. Undefined for a video that is shown straight. */
  get: (video: HTMLVideoElement) => { turn: number, mirror: boolean } | undefined
  /** Event dispatched on the video after its transform changed. */
  changeEvent: string
}

/** The default renderer uses rem units and reads frames directly from the video element. */
export type AmbientRendererOptions = {
  unit?: AmbientUnit
  canvasSource?: AmbientCanvasSource
  orientation?: AmbientOrientation
}

// Poll still scenes more often for cuts. During motion the GPU already updates the glow every 100 ms.
const AMBIENT_READBACK_SETTLED_MS = 200
const AMBIENT_READBACK_ACTIVE_MS = 300

type CanvasTarget = {
  canvas: HTMLCanvasElement
  // What the sampler paints and blends: the shown canvas itself under a CSS filter, or a sample-sized canvas the
  // shown one redraws through a baked filter. Blending there keeps every pixel opaque, where blending the blurred
  // canvas would build up alpha along its faded edges.
  source: HTMLCanvasElement
  kind: 'glow' | 'bars'
  fullPage: boolean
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

const unitPx = (canvas: HTMLCanvasElement, unit?: AmbientUnit) => {
  const doc = canvas.ownerDocument
  const view = doc.defaultView ?? window
  const size = Number.parseFloat(unit
    ? view.getComputedStyle(canvas).getPropertyValue(unit)
    : view.getComputedStyle(doc.documentElement).fontSize)
  return Number.isFinite(size) && size > 0 ? size : unit ? 10 : 16
}

const measureTarget = (video: HTMLVideoElement, target: CanvasTarget, options: AmbientRendererOptions, resizeBaked = true) => {
  const { canvas, source } = target
  const cRect = canvas.getBoundingClientRect()
  const vRect = video.getBoundingClientRect()
  const canvasFrame = options.canvasSource?.get(video)
  const size = [canvasFrame?.width ?? video.videoWidth, canvasFrame?.height ?? video.videoHeight] as const
  // a video on its side was measured with its box on its side
  const [width, height] = (options.orientation?.get(video)?.turn ?? 0) % 180 ? [size[1], size[0]] : size
  const measurable = cRect.width > 0 && cRect.height > 0 && vRect.width > 0 && vRect.height > 0
  const contained = computeContainedVideoRect(vRect.width, vRect.height, width, height)
  const rect = measurable
    ? {
        x: (vRect.left + contained.x - cRect.left) * source.width / cRect.width,
        y: (vRect.top + contained.y - cRect.top) * source.height / cRect.height,
        width: contained.width * source.width / cRect.width,
        height: contained.height * source.height / cRect.height,
      }
    : computeContainedVideoRect(source.width, source.height, width, height)
  target.cachedRect = rect
  target.measuredKey = `${rect.x.toFixed(2)},${rect.y.toFixed(2)},${rect.width.toFixed(2)},${rect.height.toFixed(2)}`
  target.rectDirty = false

  // The bars sit behind the video, so they show nothing while the picture fills the whole player.
  const box = target.kind === 'bars' ? canvas.parentElement?.getBoundingClientRect() : undefined
  target.covered = Boolean(
    measurable && box && box.width > 0 && box.height > 0
    && vRect.left + contained.x <= box.left + 1
    && vRect.top + contained.y <= box.top + 1
    && vRect.left + contained.x + contained.width >= box.right - 1
    && vRect.top + contained.y + contained.height >= box.bottom - 1,
  )

  if (source === canvas || !resizeBaked) return
  const baked = computeAmbientBakedCanvas(cRect.width, cRect.height, target.filter, unitPx(canvas, options.unit))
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
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'medium'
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

const createVideoSampler = (video: HTMLVideoElement, options: AmbientRendererOptions): VideoSampler => {
  const doc = video.ownerDocument
  const view = doc.defaultView ?? window
  const { canvasSource, orientation } = options
  const surface = () => canvasSource?.get(video)

  // Keep scaling on the GPU. CPU-backed drawImage copied the full 4K frame back at 7 ms per sample in Chromium.
  const buffer = (width: number, height: number) => {
    const canvas = doc.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d', { willReadFrequently: false })
    if (ctx) ctx.imageSmoothingQuality = 'medium'
    return { canvas, ctx }
  }
  const { canvas: scratch, ctx: scratchCtx } = buffer(AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT)
  let readbackBlocked = false
  const { canvas: pyramid16, ctx: pyramid16Ctx } = buffer(16, 9)
  const { canvas: glowCanvas, ctx: glowCtx } = buffer(AMBIENT_GLOW_GRID_WIDTH, AMBIENT_GLOW_GRID_HEIGHT)
  const { canvas: pyramid4, ctx: pyramid4Ctx } = buffer(4, 3)

  const previousPixels = new Uint8ClampedArray(AMBIENT_SAMPLE_WIDTH * AMBIENT_SAMPLE_HEIGHT * 4)

  const targets = new Set<CanvasTarget>()
  let lastCrop: AmbientCrop = { x: 0, y: 0, w: AMBIENT_SAMPLE_WIDTH, h: AMBIENT_SAMPLE_HEIGHT }
  let cropState: AmbientCropState = { crop: lastCrop, streak: 0 }
  let lastAverageColor: string | undefined
  let glowUsesCroppedGrid = false
  let hasSample = false
  let frameId = 0
  let vfcId = 0
  let easeId = 0
  let lastSampled = Number.NEGATIVE_INFINITY
  let lastReadbackAt = Number.NEGATIVE_INFINITY
  let lastFrameKey: number | undefined
  let lastPainted = 0
  let sampleSeq = 0
  let captureInFlight = 0
  let destroyed = false
  // An upper bound, in 8-bit levels, on how far the painted glow still is from the newest sample.
  let pendingLevels = 0

  const anyLive = () => {
    for (const target of targets) if (isLive(target)) return true
    return false
  }

  const anyBaked = () => {
    for (const target of targets) if (target.source !== target.canvas) return true
    return false
  }

  // Use the same GPU downsampling on every frame so the glow does not pulse between CPU readbacks.
  const updateGlowCanvas = (crop: AmbientCrop): boolean => {
    if (!glowCtx || !pyramid16Ctx || !pyramid4Ctx) return false
    pyramid16Ctx.clearRect(0, 0, pyramid16.width, pyramid16.height)
    pyramid16Ctx.drawImage(scratch, crop.x, crop.y, crop.w, crop.h, 0, 0, pyramid16.width, pyramid16.height)
    glowCtx.clearRect(0, 0, AMBIENT_GLOW_GRID_WIDTH, AMBIENT_GLOW_GRID_HEIGHT)
    glowCtx.drawImage(pyramid16, 0, 0, pyramid16.width, pyramid16.height, 0, 0, AMBIENT_GLOW_GRID_WIDTH, AMBIENT_GLOW_GRID_HEIGHT)
    pyramid4Ctx.clearRect(0, 0, pyramid4.width, pyramid4.height)
    pyramid4Ctx.drawImage(glowCanvas, 0, 0, AMBIENT_GLOW_GRID_WIDTH, AMBIENT_GLOW_GRID_HEIGHT, 0, 0, pyramid4.width, pyramid4.height)
    glowCtx.clearRect(0, 0, AMBIENT_GLOW_GRID_WIDTH, AMBIENT_GLOW_GRID_HEIGHT)
    glowCtx.drawImage(pyramid4, 0, 0, pyramid4.width, pyramid4.height, 0, 0, AMBIENT_GLOW_GRID_WIDTH, AMBIENT_GLOW_GRID_HEIGHT)
    return true
  }

  const drawTarget = (target: CanvasTarget, instant: boolean, alpha: number) => {
    if (!hasSample) return
    if (target.rectDirty || !target.cachedRect) measureTarget(video, target, options)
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
    const previousSmoothing = ctx.imageSmoothingEnabled
    const previousQuality = ctx.imageSmoothingQuality
    ctx.globalAlpha = snap ? 1 : alpha
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'medium'
    const { width, height } = target.source
    const seamlessPasses = target.source !== target.canvas ? 1 : undefined
    if (target.kind === 'glow') {
      const sourceCrop = glowUsesCroppedGrid ? undefined : lastCrop
      drawAmbientFrame(ctx, glowCanvas, AMBIENT_GLOW_GRID_WIDTH, AMBIENT_GLOW_GRID_HEIGHT, width, height, rect, sourceCrop, target.fillMode, lastAverageColor, snap, seamlessPasses)
    } else {
      drawAmbientFrame(ctx, scratch, AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT, width, height, rect, lastCrop, target.fillMode, lastAverageColor, snap, seamlessPasses)
    }
    ctx.globalAlpha = previousAlpha
    ctx.imageSmoothingEnabled = previousSmoothing
    ctx.imageSmoothingQuality = previousQuality
    target.seeded = true
    target.lastRectKey = key
    target.lastFillMode = target.fillMode
    presentTarget(target)
  }

  const paintTargets = (instant: boolean, now: number) => {
    const rawDt = lastPainted > 0 ? now - lastPainted : Number.POSITIVE_INFINITY
    const dtMs = instant
      ? rawDt
      : Number.isFinite(rawDt)
        ? Math.min(rawDt, AMBIENT_INTERVAL_MS)
        : paintInterval()
    let minAlpha = 1
    let paintedLive = false
    for (const target of targets) {
      const alpha = target.fullPage
        ? computeAmbientBlendAlpha(dtMs, instant, AMBIENT_FULL_PAGE_BLEND_TAU_MS, AMBIENT_FULL_PAGE_MIN_BLEND_ALPHA)
        : computeAmbientBlendAlpha(dtMs, instant)
      drawTarget(target, instant, alpha)
      if (isLive(target)) {
        paintedLive = true
        minAlpha = Math.min(minAlpha, alpha)
      }
    }
    lastPainted = now
    pendingLevels = instant || !paintedLive || minAlpha >= 1 ? 0 : pendingLevels * (1 - minAlpha)
  }

  const processScratchFrame = (instant: boolean, now: number) => {
    let crop = lastCrop
    let averageColor = lastAverageColor
    let delta = 0
    const needsAverage = [...targets].some(target => target.fillMode === 'average')
    const readbackInterval = pendingLevels < AMBIENT_SETTLED_LEVELS ? AMBIENT_READBACK_SETTLED_MS : AMBIENT_READBACK_ACTIVE_MS
    const shouldReadback = !readbackBlocked && (
      !hasSample || instant || (needsAverage && lastAverageColor === undefined) || now - lastReadbackAt >= readbackInterval - 15
    )
    if (shouldReadback) {
      lastReadbackAt = now
      delta = 255
      try {
        const data = scratchCtx!.getImageData(0, 0, AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT).data
        const detectedCrop = detectSymmetricBarCrop(data, AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT)
        const hasSignal = hasAmbientFrameSignal(data, AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT)
        cropState = nextStabilizedAmbientCrop(cropState, detectedCrop, { instant: instant || !hasSample, hasSignal })
        crop = cropState.crop
        if (needsAverage) {
          averageColor = computeAverageFrameColor(data, AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT, crop)
        }
        const sameCrop = sameAmbientCrop(crop, lastCrop)
        if (hasSample && glowUsesCroppedGrid && sameCrop) delta = maxChannelDelta(data, previousPixels)
        previousPixels.set(data)
      } catch (error) {
        // A cross-origin frame taints the scratch canvas for this entire source.
        if (typeof error === 'object' && error && 'name' in error && error.name === 'SecurityError') readbackBlocked = true
        averageColor = undefined
      }
    }
    if (readbackBlocked) delta = 255
    glowUsesCroppedGrid = updateGlowCanvas(crop)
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
    // A settled glow starts easing as if one paint interval had passed, rather than snapping after a long idle.
    if (delta > 0 && pendingLevels < AMBIENT_SETTLED_LEVELS) lastPainted = Math.max(lastPainted, now - paintInterval())
    if (delta > 0) pendingLevels = Math.min(255, pendingLevels + delta)
    if (pendingLevels >= AMBIENT_SETTLED_LEVELS) paintTargets(false, now)
    scheduleEase()
  }

  /** Stretches the frame over the whole sample, turned and mirrored as it is on screen. */
  const drawSample = (ctx: CanvasRenderingContext2D, frame: CanvasImageSource) => {
    const shown = orientation?.get(video)
    if (!shown) return ctx.drawImage(frame, 0, 0, AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT)
    ctx.save()
    ctx.scale(AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT)
    ctx.translate(0.5, 0.5)
    ctx.rotate(shown.turn * Math.PI / 180)
    ctx.scale(shown.mirror ? -1 : 1, 1)
    ctx.drawImage(frame, -0.5, -0.5, 1, 1)
    ctx.restore()
  }

  const nativeReady = () => video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0

  const sample = (instant: boolean, now = view.performance.now()) => {
    const frame = surface()
    if (destroyed || !scratchCtx || (frame ? frame.hidden || !frame.width || !frame.height : !nativeReady())) return
    if (!instant && !anyLive()) return
    // HDR in Firefox, whose frames are not what the page shows (`engine/hdr-video.ts`)
    scratchCtx.filter = video.dataset.hdrFilter ?? 'none'
    const drawSync = () => {
      sampleSeq += 1
      drawSample(scratchCtx, frame ?? video)
      processScratchFrame(instant, now)
    }
    if (instant || frame || !shouldUseImageBitmapSampling()) {
      try {
        drawSync()
      } catch {
        // Ignore transient frame-read errors before the first decoded frame.
      }
      return
    }
    if (captureInFlight) return
    lastSampled = now
    const seq = ++sampleSeq
    captureInFlight = seq
    void createImageBitmap(video, {
      resizeWidth: AMBIENT_SAMPLE_WIDTH,
      resizeHeight: AMBIENT_SAMPLE_HEIGHT,
      resizeQuality: 'medium',
    })
      .then(
        (bitmap) => {
          if (captureInFlight === seq) captureInFlight = 0
          try {
            if (destroyed || seq !== sampleSeq) return
            if (!anyLive() || surface() || !nativeReady()) return
            scratchCtx.clearRect(0, 0, AMBIENT_SAMPLE_WIDTH, AMBIENT_SAMPLE_HEIGHT)
            drawSample(scratchCtx, bitmap)
            processScratchFrame(false, view.performance.now())
          } catch {
            // Ignore transient frame-read errors once bitmap capture succeeded.
          } finally {
            bitmap.close()
          }
        },
        () => {
          if (captureInFlight === seq) captureInFlight = 0
          if (destroyed || seq !== sampleSeq || surface() || !nativeReady() || !anyLive()) return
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
      view.cancelAnimationFrame(frameId)
      frameId = 0
    }
    if (vfcId !== 0 && typeof video.cancelVideoFrameCallback === 'function') {
      video.cancelVideoFrameCallback(vfcId)
      vfcId = 0
    }
    if (easeId !== 0) {
      view.cancelAnimationFrame(easeId)
      easeId = 0
    }
  }

  const playing = () => !video.paused && !video.ended && doc.visibilityState === 'visible'

  // A CSS blurred glow paints only at samples, since each paint makes the browser redo the blur.
  const paintInterval = () => anyBaked() ? AMBIENT_PAINT_INTERVAL_MS : AMBIENT_INTERVAL_MS

  // Video frames pace the easing paints (`tick`). Once they come two paint intervals apart (a slideshow, a lyric video,
  // a slow playback rate), animation frames take over, so a cut does not hold a half blended glow until the next video
  // frame. Painting on every animation frame instead added a third more paints to 25 fps video.
  const ease = (now: number) => {
    easeId = 0
    if (!playing() || !anyLive()) return
    if (now - lastPainted >= 2 * paintInterval()) paintTargets(false, now)
    scheduleEase()
  }

  const scheduleEase = () => {
    if (easeId === 0 && pendingLevels >= AMBIENT_SETTLED_LEVELS) easeId = view.requestAnimationFrame(ease)
  }

  // `now` is the frame's timestamp and `frameKey` tells frames apart, so a callback showing the frame already sampled
  // reads nothing back.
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
    if (!playing() || surface()) return
    if (typeof video.requestVideoFrameCallback === 'function') {
      vfcId = video.requestVideoFrameCallback((now, metadata) => {
        vfcId = 0
        tick(now, metadata.presentedFrames)
      })
      return
    }
    frameId = view.requestAnimationFrame((now) => {
      frameId = 0
      tick(now, video.currentTime)
    })
  }

  const onResize = () => {
    for (const target of targets) target.rectDirty = true
    sample(!hasSample || video.paused)
  }

  // At once, as the picture itself, and for the bars it covered until now as well.
  const onTurned = () => {
    for (const target of targets) target.rectDirty = true
    sample(true)
  }

  // The picture of a paused video can come a moment after `loadeddata` or `seeked`. A canvas gets nothing before that, or
  // the picture from before the seek.
  const awaitPicture = () => {
    if (!video.paused || vfcId !== 0 || surface() || typeof video.requestVideoFrameCallback !== 'function') return
    vfcId = video.requestVideoFrameCallback(() => {
      vfcId = 0
      sample(true)
    })
  }

  const syncPlayback = () => {
    sample(true)
    cancelLoop()
    scheduleNext()
    awaitPicture()
  }

  const resumePlayback = () => {
    if (!hasSample) sample(true)
    cancelLoop()
    scheduleNext()
  }

  const onPause = () => {
    cancelLoop()
    if (!hasSample) sample(true)
  }

  const onSeeked = () => {
    sample(true)
    awaitPicture()
  }
  const onCanvasFrame = () => {
    if (!surface()) return
    if (video.paused || !hasSample) sample(true)
    else tick(view.performance.now(), video.currentTime)
  }

  const onEmptied = () => {
    cancelLoop()
    // Invalidate bitmap captures before the video element starts serving a different source.
    sampleSeq += 1
    captureInFlight = 0
    if (readbackBlocked) {
      // Resizing resets the origin-clean flag. clearRect alone leaves every downstream canvas tainted.
      const buffers = new Set([scratch, pyramid16, glowCanvas, pyramid4])
      for (const { source, canvas } of targets) {
        buffers.add(source)
        buffers.add(canvas)
      }
      for (const canvas of buffers) {
        canvas.setAttribute('width', String(canvas.width))
        const ctx = canvas.getContext('2d')
        if (ctx) ctx.imageSmoothingQuality = 'medium'
      }
      readbackBlocked = false
    }
    hasSample = false
    lastAverageColor = undefined
    lastFrameKey = undefined
    lastCrop = { x: 0, y: 0, w: AMBIENT_SAMPLE_WIDTH, h: AMBIENT_SAMPLE_HEIGHT }
    cropState = { crop: lastCrop, streak: 0 }
    pendingLevels = 0
    for (const target of targets) {
      target.rectDirty = true
      target.seeded = false
      target.covered = false
      const { canvas } = target
      canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
    }
  }

  // Redraws one target after `change` resizes or reveals it. While the loop already samples for a live target (this one
  // included, as it was before the change) or the video is paused, the newest sample is current, so a window drag
  // resize reads nothing back. Otherwise take a new sample.
  const revive = (target: CanvasTarget, change: () => void) => {
    const current = hasSample && (video.paused || anyLive())
    change()
    if (current) drawTarget(target, true, 1)
    // an off-screen canvas needs nothing now: the IntersectionObserver reads the video again when it comes back
    else if (target.visible) sample(true)
  }

  const redrawOnScroll = (target: CanvasTarget) => {
    if (!hasSample || !target.visible) return
    const prevKey = target.measuredKey
    const prevSeeded = target.seeded
    const needsBakeResize = target.source !== target.canvas && target.canvas.dataset.ambientBakedFilter === undefined
    measureTarget(video, target, options, needsBakeResize)
    if (!isLive(target)) {
      target.seeded = false
      return
    }
    if (prevSeeded && prevKey === target.measuredKey) return
    drawTarget(target, true, 1)
  }

  if (canvasSource) video.addEventListener(canvasSource.frameEvent, onCanvasFrame)
  if (orientation) video.addEventListener(orientation.changeEvent, onTurned)
  video.addEventListener('emptied', onEmptied)
  video.addEventListener('loadedmetadata', syncPlayback)
  video.addEventListener('loadeddata', syncPlayback)
  video.addEventListener('resize', onResize)
  video.addEventListener('playing', resumePlayback)
  video.addEventListener('seeked', onSeeked)
  video.addEventListener('play', resumePlayback)
  video.addEventListener('pause', onPause)
  doc.addEventListener('visibilitychange', syncPlayback)
  scheduleNext()
  awaitPicture()

  return {
    targets,
    hasSample: () => hasSample,
    hasAverageColor: () => lastAverageColor !== undefined,
    sample: instant => sample(instant),
    drawTarget,
    redrawOnScroll,
    revive,
    destroy: () => {
      destroyed = true
      cancelLoop()
      if (canvasSource) video.removeEventListener(canvasSource.frameEvent, onCanvasFrame)
      if (orientation) video.removeEventListener(orientation.changeEvent, onTurned)
      video.removeEventListener('emptied', onEmptied)
      video.removeEventListener('loadedmetadata', syncPlayback)
      video.removeEventListener('loadeddata', syncPlayback)
      video.removeEventListener('resize', onResize)
      video.removeEventListener('playing', resumePlayback)
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('play', resumePlayback)
      video.removeEventListener('pause', onPause)
      doc.removeEventListener('visibilitychange', syncPlayback)
    },
  }
}

/**
 * Create one renderer per host configuration. All layers on a video share a single sampling loop.
 * Unsubscribe each layer when hidden or unmounted. The last unsubscribe stops all frame callbacks.
 */
export const createAmbientRenderer = (options: AmbientRendererOptions = {}) => {
  const samplers = new WeakMap<HTMLVideoElement, VideoSampler>()

  /** Subscribes a glow or inner-bar canvas to smoothed, throttled samples from `video`. */
  const subscribeAmbientVideo = (
    video: HTMLVideoElement,
    canvas: HTMLCanvasElement,
    kind: 'glow' | 'bars',
    fillMode: AmbientFillMode,
    filter: AmbientFilter,
    fullPage = false,
  ): (() => void) => {
    let sampler = samplers.get(video)
    if (!sampler) {
      sampler = createVideoSampler(video, options)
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
      fullPage,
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
    const markDirtyAndRedraw = () => sampler.revive(target, () => {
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
          sampler.revive(target, () => {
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
        sampler.redrawOnScroll(target)
      })
    }
    if (fullPage) view.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      if (!sampler.targets.delete(target)) return
      observer?.disconnect()
      visibility?.disconnect()
      view.removeEventListener('resize', markDirtyAndRedraw)
      doc.removeEventListener('fullscreenchange', markDirtyAndRedraw)
      doc.removeEventListener('webkitfullscreenchange', markDirtyAndRedraw)
      if (fullPage) view.removeEventListener('scroll', onScroll)
      if (scrollFrame !== 0) view.cancelAnimationFrame(scrollFrame)
      if (sampler.targets.size === 0) {
        sampler.destroy()
        if (samplers.get(video) === sampler) samplers.delete(video)
      }
    }
  }

  return { ...createLayout(options.unit), subscribeAmbientVideo }
}
