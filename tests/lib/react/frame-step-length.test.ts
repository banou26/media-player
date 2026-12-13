import { describe, expect, it } from 'vite-plus/test'

import { estimateFrameLength, MIN_FRAME_GAP } from '../../../src/lib/react/hooks/use-frame-step'

describe('estimateFrameLength', () => {
  it('prefers valid container knownFrameRate over empty or dropped gaps', () => {
    const filmFps = 24000 / 1001
    expect(estimateFrameLength([], filmFps)).toBeCloseTo(1 / filmFps, 8)
    expect(estimateFrameLength([0.083, 0.084, 0.125, 0.083, 0.084], filmFps)).toBeCloseTo(1 / filmFps, 8)
    expect(estimateFrameLength([0.067, 0.05, 0.116, 0.05, 0.084], 60)).toBeCloseTo(1 / 60, 8)
  })

  it('ignores invalid knownFrameRate values and falls back to gap estimation', () => {
    const gaps = [0.017, 0.016, 0.017, 0.017, 0.016, 0.017]
    for (const bad of [0, -24, Number.NaN, Number.POSITIVE_INFINITY, 1000]) {
      expect(estimateFrameLength(gaps, bad)).toBeCloseTo(1 / 60, 3)
    }
  })

  it('recovers 23.976 fps when fewer than 10 percent of gaps are 1-frame gaps', () => {
    const gaps = [
      0.042,
      0.083, 0.084, 0.083, 0.125, 0.083, 0.084, 0.125,
      0.083, 0.084, 0.083, 0.125, 0.083, 0.084, 0.083,
    ]
    expect(estimateFrameLength(gaps)).toBeCloseTo(1001 / 24000, 3)
  })

  it('recovers 23.976 fps when 0 percent of gaps are 1-frame gaps', () => {
    const gaps = [0.083, 0.084, 0.125, 0.083, 0.084, 0.125, 0.083]
    expect(estimateFrameLength(gaps)).toBeCloseTo(1001 / 24000, 3)
  })

  it('recovers 60 fps when 0 percent of gaps are 1-frame gaps', () => {
    const gaps = [0.067, 0.05, 0.116, 0.05, 0.084, 0.05, 0.05, 0.066, 0.05, 0.067, 0.05]
    expect(estimateFrameLength(gaps)).toBeCloseTo(1 / 60, 3)
  })

  it('recovers unbiased 60 fps from quantization-skewed Matroska gaps', () => {
    const gaps = [0.033, 0.034, 0.016, 0.034, 0.05, 0.016, 0.016, 0.033, 0.05, 0.05, 0.05, 0.016, 0.033]
    expect(estimateFrameLength(gaps)).toBeCloseTo(1 / 60, 3)
  })

  it('does not over-subdivide true VFR 24/30 fps gaps to 120 fps', () => {
    const gaps = [0.033, 0.034, 0.041, 0.042, 0.033, 0.042]
    expect(estimateFrameLength(gaps)).toBeCloseTo(1 / 30, 3)
  })

  it('learns native 120 fps gaps without drops', () => {
    const gaps = Array.from({ length: 8 }, () => 1 / 120)
    expect(estimateFrameLength(gaps)).toBeCloseTo(1 / 120, 4)
  })

  it('filters out sub-MIN_FRAME_GAP duplicate callback glitches', () => {
    const gaps = [0.0005, 0.0001, 0.041, 0.042, 0.042, 0.041, 0.042]
    expect(estimateFrameLength([MIN_FRAME_GAP / 2, ...gaps])).toBeCloseTo(1001 / 24000, 3)
  })
})
