import { describe, expect, it } from 'vite-plus/test'

import {
  AMBIENT_BAKED_BLUR_PX,
  AMBIENT_BAR_OPACITY,
  AMBIENT_OPACITY,
  computeAmbientBakedCanvas,
  computeAmbientBlendAlpha,
  computeAverageFrameColor,
  computeContainedVideoRect,
  detectSymmetricBarCrop,
  downsampleForGlow,
  drawAmbientFrame,
  drawEdgeMatchedFrame,
  type AmbientDrawContext,
} from '../../../src/lib/ambient'
import {
  ambientBarOpacity,
  ambientOpacity,
  coerceAmbientArea,
  coerceAmbientFillMode,
  coerceAmbientSpread,
  computeAmbientGlowVars,
  formatAmbientFilter,
} from '../../../src/lib/engine/ambient'

const makePixels = (width: number, height: number, fill: (x: number, y: number) => [number, number, number, number?]) => {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a = 255] = fill(x, y)
      const i = (y * width + x) * 4
      data[i] = r
      data[i + 1] = g
      data[i + 2] = b
      data[i + 3] = a
    }
  }
  return data
}

describe('ambient option coercion and CSS variable helpers', () => {
  it('coerces unknown options to defaults and clamps spread', () => {
    expect(coerceAmbientArea('sides')).toBe('sides')
    expect(coerceAmbientArea('invalid')).toBe('around')
    expect(coerceAmbientFillMode('vivid')).toBe('vivid')
    expect(coerceAmbientFillMode('unknown')).toBe('edge')
    expect(coerceAmbientSpread(10)).toBe(25)
    expect(coerceAmbientSpread(500)).toBe(200)
    expect(coerceAmbientSpread(149.6)).toBe(150)
    expect(coerceAmbientSpread(Number.NaN)).toBe(100)
  })

  it('computes opacity across fullscreen, Document PiP, and reduced motion', () => {
    expect(ambientOpacity({ enabled: true, fullscreen: false, inWindow: false, reducedMotion: false })).toBe(AMBIENT_OPACITY)
    expect(ambientOpacity({ enabled: false, fullscreen: false, inWindow: false, reducedMotion: false })).toBe(0)
    expect(ambientOpacity({ enabled: true, fullscreen: true, inWindow: false, reducedMotion: false })).toBe(0)
    expect(ambientOpacity({ enabled: true, fullscreen: false, inWindow: true, reducedMotion: false })).toBe(0)
    expect(ambientOpacity({ enabled: true, fullscreen: false, inWindow: false, reducedMotion: true })).toBe(0)

    expect(ambientBarOpacity({ enabled: true, fullscreen: false, inWindow: false, reducedMotion: false, hasFrame: true })).toBe(AMBIENT_BAR_OPACITY)
    expect(ambientBarOpacity({ enabled: true, fullscreen: false, inWindow: false, reducedMotion: false, hasFrame: false })).toBe(0)
    expect(ambientBarOpacity({ enabled: true, fullscreen: false, inWindow: false, reducedMotion: false, hasFrame: true, fullPage: true })).toBe(0)
    expect(ambientBarOpacity({ enabled: true, fullscreen: false, inWindow: true, reducedMotion: false, hasFrame: true })).toBe(0)
  })

  it('formats filters and glow layout vars using --mp-unit across all area modes', () => {
    expect(formatAmbientFilter({ blurUnits: 7.6, saturate: 1.65, brightness: 1.08 }))
      .toBe('blur(calc(7.60 * var(--mp-unit))) saturate(1.65) brightness(1.08)')

    const around = computeAmbientGlowVars('around', 100, 'edge')
    expect(around.position).toBe('absolute')
    expect(around.left).toBe('calc(-6.40 * var(--mp-unit))')
    expect(around.bottom).toBe('calc(-11.20 * var(--mp-unit))')
    expect(around.mask).toContain('linear-gradient')

    const sides = computeAmbientGlowVars('sides', 100, 'vivid')
    expect(sides.top).toBe('0px')
    expect(sides.bottom).toBe('0px')
    expect(sides.left).toBe('calc(-9.60 * var(--mp-unit))')
    expect(sides.opacityScale).toBe(1.15)

    const topBottom = computeAmbientGlowVars('top-bottom', 100, 'average')
    expect(topBottom.left).toBe('0px')
    expect(topBottom.right).toBe('0px')
    expect(topBottom.top).toBe('calc(-6.40 * var(--mp-unit))')
    expect(topBottom.opacityScale).toBe(0.95)

    const fullPage = computeAmbientGlowVars('full-page', 100, 'edge')
    expect(fullPage.position).toBe('fixed')
    expect(fullPage.mask).toBe('none')
    expect(fullPage.opacityScale).toBe(0.85)
  })
})

describe('ambient frame sampling and drawing helpers', () => {
  it('crops symmetric letterbox or pillarbox bars while preserving asymmetric dark scenes', () => {
    const letterboxed = makePixels(10, 10, (_x, y) => (y < 2 || y >= 8 ? [0, 0, 0] : [180, 90, 40]))
    expect(detectSymmetricBarCrop(letterboxed, 10, 10)).toEqual({ x: 0, y: 2, w: 10, h: 6 })

    const asymmetric = makePixels(10, 10, (_x, y) => (y < 2 ? [0, 0, 0] : [120, 140, 200]))
    expect(detectSymmetricBarCrop(asymmetric, 10, 10)).toEqual({ x: 0, y: 0, w: 10, h: 10 })

    const allBlack = makePixels(10, 10, () => [0, 0, 0])
    expect(detectSymmetricBarCrop(allBlack, 10, 10)).toEqual({ x: 0, y: 0, w: 10, h: 10 })
  })

  it('computes contained video rect, average color, blend alpha, and baked canvas dimensions', () => {
    expect(computeContainedVideoRect(160, 160, 16, 9)).toEqual({ x: 0, y: 35, width: 160, height: 90 })
    expect(computeContainedVideoRect(320, 90, 16, 9)).toEqual({ x: 80, y: 0, width: 160, height: 90 })

    const pixels = makePixels(4, 4, (x) => (x < 2 ? [100, 150, 200] : [200, 50, 100]))
    expect(computeAverageFrameColor(pixels, 4, 4)).toBe('rgb(150, 100, 150)')

    expect(computeAmbientBlendAlpha(250)).toBe(1)
    expect(computeAmbientBlendAlpha(10, true)).toBe(1)
    expect(computeAmbientBlendAlpha(30)).toBeGreaterThan(0.2)
    expect(computeAmbientBlendAlpha(30)).toBeLessThan(1)

    const baked = computeAmbientBakedCanvas(800, 450, { blurUnits: 7.6, saturate: 1.65, brightness: 1.08 }, 10)
    expect(baked.width).toBe(Math.round(800 / (76 / AMBIENT_BAKED_BLUR_PX)))
    expect(baked.height).toBe(Math.round(450 / (76 / AMBIENT_BAKED_BLUR_PX)))
    expect(baked.filter).toContain('saturate(1.65) brightness(1.08)')
  })

  it('downsamples pixels smoothly and draws edge-matched or average frames', () => {
    const src = makePixels(8, 4, (x) => (x < 4 ? [255, 0, 0] : [0, 0, 255]))
    const out = downsampleForGlow(src, 8, 4, undefined, 4, 2)
    expect(out.length).toBe(4 * 2 * 4)
    expect(out[0]).toBeGreaterThan(out[12]!)
    expect(out[14]).toBeGreaterThan(out[2]!)

    const calls: string[] = []
    const ctx: AmbientDrawContext = {
      clearRect: () => calls.push('clear'),
      drawImage: (_i, _sx, _sy, _sw, _sh, dx, dy, dw, dh) => calls.push(`draw:${dx}:${dy}:${dw}:${dh}`),
      save: () => calls.push('save'),
      restore: () => calls.push('restore'),
      translate: () => {},
      scale: () => {},
      fillRect: (x, y, w, h) => calls.push(`fill:${x}:${y}:${w}:${h}`),
    }

    drawEdgeMatchedFrame(ctx, {} as CanvasImageSource, 32, 18, 100, 80, { x: 20, y: 10, width: 60, height: 60 })
    // 1 center draw + 4 edge strips + 4 corner patches
    expect(calls.filter((entry) => entry.startsWith('draw:'))).toHaveLength(9)

    calls.length = 0
    drawAmbientFrame(ctx, {} as CanvasImageSource, 32, 18, 100, 80, { x: 0, y: 0, width: 100, height: 80 }, undefined, 'average', 'rgb(10, 20, 30)')
    expect(calls).toEqual(['clear', 'fill:0:0:100:80'])
    expect(ctx.fillStyle).toBe('rgb(10, 20, 30)')
  })
})
