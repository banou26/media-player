import type { TimeRangesLike } from '../../../src/lib/react/media'

import { describe, expect, it } from 'vite-plus/test'

import {
  atLiveEdge,
  clampToWindow,
  expiredLiveResumeTime,
  formatLiveOffset,
  fractionAtTime,
  liveBarProgress,
  mapBufferedToWindow,
  normalizeSeekRanges,
  resolveMediaSeekWindow,
  safeLiveEdge,
  seekWindowFromRanges,
  timeAtFraction,
} from '../../../src/lib/utils/seek-window'

const LIVE = { start: 7_160_913.1, end: 7_204_108.1 }

const rangesOf = (pairs: readonly (readonly [number, number])[]): TimeRangesLike => ({
  length: pairs.length,
  start: (i) => pairs[i]?.[0] ?? 0,
  end: (i) => pairs[i]?.[1] ?? 0,
})

describe('seek-window utilities', () => {
  it('preserves ordinary finite VOD windows and ignores live-only edge cases', () => {
    expect(seekWindowFromRanges(213, rangesOf([[10, 50]]))).toEqual({
      isLive: false,
      window: { start: 0, end: 213 },
      ranges: [[0, 213]],
    })
    expect(seekWindowFromRanges(Number.NaN, undefined)).toEqual({
      isLive: false,
      window: null,
      ranges: [],
    })
    expect(seekWindowFromRanges(0, undefined)).toEqual({
      isLive: false,
      window: null,
      ranges: [],
    })
  })

  it('has none for a media that can only be at its beginning', () => {
    expect(seekWindowFromRanges(213, rangesOf([[0, 0]])).window).toBeNull()
  })

  it('normalizes overlapping, unsorted, negative-start, empty, and disjoint ranges', () => {
    expect(normalizeSeekRanges(rangesOf([
      [-10, 20],
      [15, 40],
      [Number.NaN, 50],
      [60, 60],
      [80, 70],
      [100, 160],
    ]))).toEqual([
      [0, 40],
      [100, 160],
    ])

    expect(seekWindowFromRanges(Number.POSITIVE_INFINITY, rangesOf([]))).toEqual({
      isLive: true,
      window: null,
      ranges: [],
    })
    expect(seekWindowFromRanges(Number.POSITIVE_INFINITY, rangesOf([[1000, 1000]]))).toEqual({
      isLive: true,
      window: null,
      ranges: [],
    })
    expect(seekWindowFromRanges(Number.POSITIVE_INFINITY, rangesOf([[10, 40], [100, 160]]))).toEqual({
      isLive: true,
      window: { start: 100, end: 160 },
      ranges: [[10, 40], [100, 160]],
    })
  })

  it('maps shares and clamps strictly inside nonzero live windows', () => {
    expect(timeAtFraction(LIVE, 0)).toBe(LIVE.start)
    expect(timeAtFraction(LIVE, 0.5)).toBeCloseTo(7_182_510.6, 1)
    expect(timeAtFraction(LIVE, 1)).toBe(LIVE.end)
    expect(clampToWindow(LIVE, LIVE.start - 50)).toBe(LIVE.start)
    expect(clampToWindow(LIVE, LIVE.end + 50)).toBe(LIVE.end)
    expect(clampToWindow(LIVE, Number.NaN)).toBe(LIVE.start)
    expect(fractionAtTime(LIVE, LIVE.start)).toBe(0)
    expect(fractionAtTime(LIVE, LIVE.end)).toBe(1)
    expect(fractionAtTime(LIVE, LIVE.start - 10)).toBe(0)
    expect(fractionAtTime(LIVE, LIVE.end + 10)).toBe(1)
  })

  it('computes safe live edge, slack, pinning, and offset text without -0:00', () => {
    expect(safeLiveEdge(LIVE)).toBeCloseTo(LIVE.end - 2.5, 5)
    expect(safeLiveEdge({ start: 100, end: 103 })).toBeCloseTo(101.5, 5)
    expect(atLiveEdge(LIVE, LIVE.end - 1)).toBe(true)
    expect(atLiveEdge(LIVE, LIVE.end - 6)).toBe(true)
    expect(atLiveEdge(LIVE, LIVE.end - 11)).toBe(false)

    const short = { start: 1000, end: 1060 }
    expect(atLiveEdge(short, 1057.5)).toBe(true)
    expect(atLiveEdge(short, 1052.5)).toBe(false)

    expect(liveBarProgress(LIVE, LIVE.end - 2)).toEqual({ scaleX: 1, atEdge: true, behind: false })
    expect(liveBarProgress(LIVE, LIVE.start - 30)).toEqual({ scaleX: 0, atEdge: false, behind: true })
    expect(liveBarProgress(LIVE, LIVE.end - 1, { dragging: true, dragFraction: 0.4 })).toEqual({
      scaleX: 0.4,
      atEdge: true,
      behind: false,
    })
    expect(liveBarProgress(null, 0)).toEqual({ scaleX: 1, atEdge: true, behind: false })

    expect(formatLiveOffset(LIVE, LIVE.end - 0.4, 'Live')).toBe('Live')
    expect(formatLiveOffset(LIVE, LIVE.end - 300, 'Live')).toBe('-5:00')
    expect(formatLiveOffset(short, 1030, 'Live')).toBe('-0:30')
    expect(formatLiveOffset(null, 100, 'Live')).toBe('Live')
  })

  it('resolves expired resume target only when paused behind window and outside buffer', () => {
    const window = { start: 1020, end: 1080 }
    expect(expiredLiveResumeTime(window, 1005, rangesOf([[1020, 1080]]))).toBe(1020)
    expect(expiredLiveResumeTime(window, 1005, rangesOf([[1000, 1025]]))).toBeUndefined()
    expect(expiredLiveResumeTime(window, 1030, rangesOf([]))).toBeUndefined()
    expect(expiredLiveResumeTime(null, 1005, rangesOf([]))).toBeUndefined()
  })

  it('projects buffered intervals onto the active live window only', () => {
    const window = { start: 1000, end: 1060 }
    expect(mapBufferedToWindow([[950, 990], [990, 1030], [1045, 1080]], window)).toEqual([
      [0, 0.5],
      [0.75, 1],
    ])
    expect(resolveMediaSeekWindow({ duration: Infinity, seekable: rangesOf([[1000, 1060]]) }).window).toEqual(window)
  })
})
