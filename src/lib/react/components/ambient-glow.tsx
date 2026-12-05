/// <reference types="@emotion/react/types/css-prop" />
import type { CSSProperties } from 'react'
import type { AmbientArea, AmbientFillMode } from '../../engine/ambient'

import { useEffect, useRef, useState } from 'react'
import { css } from '@emotion/react'

import {
  AMBIENT_BARS_FILTER_DEFAULT,
  AMBIENT_BARS_FILTER_VIVID,
  AMBIENT_SAMPLE_HEIGHT,
  AMBIENT_SAMPLE_WIDTH,
  ambientBarOpacity,
  ambientOpacity,
  coerceAmbientArea,
  coerceAmbientFillMode,
  coerceAmbientSpread,
  computeAmbientGlowVars,
  formatAmbientFilter,
  subscribeAmbientVideo,
  supportsCanvasFilter,
} from '../../engine/ambient'

const clearCanvas = (canvas: HTMLCanvasElement | null) => {
  const ctx = canvas?.getContext('2d')
  if (ctx && canvas) ctx.clearRect(0, 0, canvas.width, canvas.height)
}

const prefersReducedMotion = (view: Window | undefined) =>
  view && typeof view.matchMedia === 'function'
    ? view.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false

export const useReducedMotion = (
  view: Window | undefined = typeof window !== 'undefined' ? window : undefined,
  enabled = true,
) => {
  const [reducedMotion, setReducedMotion] = useState(() => enabled && prefersReducedMotion(view))

  useEffect(() => {
    if (!enabled || !view || typeof view.matchMedia !== 'function') {
      setReducedMotion(false)
      return
    }
    const query = view.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => setReducedMotion(query.matches)
    sync()
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [enabled, view])

  return reducedMotion
}

export const useVideoHasFrame = (video: HTMLVideoElement | null, enabled = true) => {
  const [hasFrame, setHasFrame] = useState(() =>
    Boolean(enabled && video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0),
  )

  useEffect(() => {
    if (!enabled || !video) {
      setHasFrame(false)
      return
    }
    const sync = () => {
      setHasFrame(video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0)
    }
    sync()
    for (const event of ['loadedmetadata', 'loadeddata', 'playing', 'resize', 'emptied'] as const) {
      video.addEventListener(event, sync)
    }
    return () => {
      for (const event of ['loadedmetadata', 'loadeddata', 'playing', 'resize', 'emptied'] as const) {
        video.removeEventListener(event, sync)
      }
    }
  }, [enabled, video])

  return hasFrame
}

const glowStyle = css`
  position: var(--ambient-position, absolute);
  top: var(--ambient-top, calc(-4.8 * var(--mp-unit)));
  right: var(--ambient-right, calc(-6.4 * var(--mp-unit)));
  bottom: var(--ambient-bottom, calc(-11.2 * var(--mp-unit)));
  left: var(--ambient-left, calc(-6.4 * var(--mp-unit)));
  z-index: -1;
  overflow: hidden;
  pointer-events: none;
  opacity: var(--ambient-opacity, 0);
  transition: opacity 0.2s ease;
  mask-image: var(--ambient-mask, none);
  mask-composite: intersect;
  -webkit-mask-image: var(--ambient-mask, none);
  -webkit-mask-composite: source-in;

  /* Extend the canvas by the blur bleed on every edge so CSS and baked blurs sample mirrored edge colors. */
  canvas {
    position: absolute;
    top: calc(-1 * var(--ambient-bleed, calc(22.8 * var(--mp-unit))));
    left: calc(-1 * var(--ambient-bleed, calc(22.8 * var(--mp-unit))));
    display: block;
    width: calc(100% + 2 * var(--ambient-bleed, calc(22.8 * var(--mp-unit))));
    height: calc(100% + 2 * var(--ambient-bleed, calc(22.8 * var(--mp-unit))));
    filter: var(--ambient-filter, blur(calc(7.6 * var(--mp-unit))) saturate(1.65) brightness(1.08));
    transform: translateZ(0);
  }

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
`

const barsStyle = css`
  position: absolute;
  inset: 0;
  z-index: -1;
  overflow: hidden;
  pointer-events: none;
  transition: opacity 0.2s ease;
  mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0.88) 0%, rgba(0, 0, 0, 1) 10%, rgba(0, 0, 0, 1) 90%, rgba(0, 0, 0, 0.88) 100%);
  -webkit-mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0.88) 0%, rgba(0, 0, 0, 1) 10%, rgba(0, 0, 0, 1) 90%, rgba(0, 0, 0, 0.88) 100%);

  canvas {
    position: absolute;
    top: calc(-4 * var(--mp-unit));
    left: calc(-4 * var(--mp-unit));
    display: block;
    width: calc(100% + calc(8 * var(--mp-unit)));
    height: calc(100% + calc(8 * var(--mp-unit)));
    filter: var(--ambient-bars-filter, ${formatAmbientFilter(AMBIENT_BARS_FILTER_DEFAULT)});
    transform: translateZ(0);
  }

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
`

/** Soft blurred color glow around the player, sampled from the video element. */
export const AmbientGlow = ({
  video,
  enabled,
  fullscreen,
  inWindow = false,
  reducedMotion: reducedMotionProp,
  area,
  spread,
  fillMode,
}: {
  video: HTMLVideoElement | null
  enabled: boolean
  fullscreen: boolean
  inWindow?: boolean
  reducedMotion?: boolean
  area?: AmbientArea
  spread?: number
  fillMode?: AmbientFillMode
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const ownReducedMotion = useReducedMotion(undefined, reducedMotionProp === undefined && enabled)
  const reducedMotion = reducedMotionProp ?? ownReducedMotion
  const resolvedArea = coerceAmbientArea(area)
  const resolvedSpread = coerceAmbientSpread(spread)
  const resolvedFillMode = coerceAmbientFillMode(fillMode)
  const vars = computeAmbientGlowVars(resolvedArea, resolvedSpread, resolvedFillMode)
  const baseOpacity = ambientOpacity({ enabled, fullscreen, inWindow, reducedMotion })
  const opacity = baseOpacity > 0 ? Math.min(0.95, baseOpacity * vars.opacityScale) : 0
  const active = opacity > 0
  const bakesFilter = supportsCanvasFilter()

  useEffect(() => {
    clearCanvas(canvasRef.current)
  }, [video])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!video) {
      clearCanvas(canvas)
      return
    }
    if (!active || !canvas) return
    return subscribeAmbientVideo(video, canvas, 'glow', resolvedFillMode, vars.filterSpec, resolvedArea === 'full-page')
  }, [active, video, resolvedFillMode, resolvedArea, vars.filter])

  if (fullscreen || inWindow) return null

  return (
    <div
      css={glowStyle}
      data-ambient-glow=''
      data-active={active ? 'true' : 'false'}
      data-ambient-area={resolvedArea}
      data-ambient-spread={String(resolvedSpread)}
      data-ambient-fill-mode={resolvedFillMode}
      style={{
        '--ambient-opacity': String(opacity),
        '--ambient-position': vars.position,
        '--ambient-top': vars.top,
        '--ambient-right': vars.right,
        '--ambient-bottom': vars.bottom,
        '--ambient-left': vars.left,
        '--ambient-bleed': vars.bleed,
        '--ambient-mask': vars.mask,
        '--ambient-filter': bakesFilter ? 'none' : vars.filter,
      } as CSSProperties}
      aria-hidden='true'
    >
      <canvas ref={canvasRef} width={AMBIENT_SAMPLE_WIDTH} height={AMBIENT_SAMPLE_HEIGHT} />
    </div>
  )
}

/**
 * Blurred video-colored backdrop painted inside the player frame behind `<video>`,
 * coloring letterbox and pillarbox margins with a smooth edge-matched gradient.
 */
export const AmbientBars = ({
  video,
  enabled,
  fullscreen,
  inWindow = false,
  fullPage = false,
  reducedMotion: reducedMotionProp,
  hasFrame: hasFrameProp,
  fillMode,
}: {
  video: HTMLVideoElement | null
  enabled: boolean
  fullscreen: boolean
  inWindow?: boolean
  fullPage?: boolean
  reducedMotion?: boolean
  hasFrame?: boolean
  fillMode?: AmbientFillMode
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const ownReducedMotion = useReducedMotion(undefined, reducedMotionProp === undefined && enabled)
  const ownHasFrame = useVideoHasFrame(video, hasFrameProp === undefined && enabled)
  const reducedMotion = reducedMotionProp ?? ownReducedMotion
  const hasFrame = hasFrameProp ?? ownHasFrame
  const resolvedFillMode = coerceAmbientFillMode(fillMode)
  const opacity = ambientBarOpacity({ enabled, fullscreen, inWindow, reducedMotion, hasFrame, fullPage })
  const active = opacity > 0
  const filter = resolvedFillMode === 'vivid' ? AMBIENT_BARS_FILTER_VIVID : AMBIENT_BARS_FILTER_DEFAULT

  useEffect(() => {
    clearCanvas(canvasRef.current)
  }, [video])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!video) {
      clearCanvas(canvas)
      return
    }
    if (!active || !canvas) return
    return subscribeAmbientVideo(video, canvas, 'bars', resolvedFillMode, filter)
  }, [active, video, resolvedFillMode, filter])

  if (fullscreen || inWindow) return null

  return (
    <div
      css={barsStyle}
      data-ambient-bars=''
      data-active={active ? 'true' : 'false'}
      data-ambient-fill-mode={resolvedFillMode}
      style={{
        opacity,
        '--ambient-bars-filter': supportsCanvasFilter() ? 'none' : formatAmbientFilter(filter),
      } as CSSProperties}
      aria-hidden='true'
    >
      <canvas ref={canvasRef} width={AMBIENT_SAMPLE_WIDTH} height={AMBIENT_SAMPLE_HEIGHT} />
    </div>
  )
}
