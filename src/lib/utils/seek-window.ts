import type { PlayerMedia, TimeRangesLike } from '../react/media'

import { formatTime } from './time'

export type SeekRange = readonly [number, number]

export type SeekWindow = {
  start: number
  end: number
}

export const LIVE_EDGE_MARGIN_SECONDS = 2.5
export const DEFAULT_SEEK_STEP = 5
export const MIN_SEEK_STEP = 1
export const MAX_SEEK_STEP = 50

/** Clamps a user-configured seek step duration in seconds to `[1, 50]` as an integer. */
export const clampSeekStep = (seconds: number): number => {
  if (!Number.isFinite(seconds)) return DEFAULT_SEEK_STEP
  return Math.max(MIN_SEEK_STEP, Math.min(MAX_SEEK_STEP, Math.round(seconds)))
}

const isTimeRanges = (ranges: TimeRangesLike | readonly SeekRange[]): ranges is TimeRangesLike =>
  !Array.isArray(ranges)

/** Normalizes TimeRanges or [start, end] pairs into sorted, disjoint, non-empty finite ranges. */
export const normalizeSeekRanges = (
  ranges: TimeRangesLike | readonly SeekRange[] | undefined,
): [number, number][] => {
  if (!ranges) return []
  const valid: [number, number][] = []
  if (isTimeRanges(ranges)) {
    for (let i = 0; i < ranges.length; i++) {
      const start = ranges.start(i)
      const end = ranges.end(i)
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue
      const clampedStart = Math.max(0, start)
      if (end > clampedStart) valid.push([clampedStart, end])
    }
  } else {
    for (const entry of ranges) {
      if (!entry) continue
      const [start, end] = entry
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue
      const clampedStart = Math.max(0, start)
      if (end > clampedStart) valid.push([clampedStart, end])
    }
  }
  if (valid.length <= 1) return valid
  valid.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: [number, number][] = [[valid[0]![0], valid[0]![1]]]
  for (let i = 1; i < valid.length; i++) {
    const [start, end] = valid[i]!
    const prev = merged.at(-1)!
    if (start <= prev[1]) prev[1] = Math.max(prev[1], end)
    else merged.push([start, end])
  }
  return merged
}

/** Whether a media says of itself that its beginning is all it can be sought to. */
export const staysAtStart = (seekable: TimeRangesLike | undefined) => seekable?.length === 1 && seekable.end(0) === 0

/** Resolves the active seek window from raw media duration and seekable ranges. */
export const seekWindowFromRanges = (
  duration: number,
  seekable: TimeRangesLike | readonly SeekRange[] | undefined,
): { isLive: boolean, window: SeekWindow | null, ranges: [number, number][] } => {
  const isLive = duration === Number.POSITIVE_INFINITY
  if (!isLive) {
    const fixed = !!seekable && isTimeRanges(seekable) && staysAtStart(seekable)
    const safeDuration = Number.isFinite(duration) && duration > 0 && !fixed ? duration : 0
    return safeDuration > 0
      ? { isLive: false, window: { start: 0, end: safeDuration }, ranges: [[0, safeDuration]] }
      : { isLive: false, window: null, ranges: [] }
  }
  const ranges = normalizeSeekRanges(seekable)
  const last = ranges.at(-1)
  return {
    isLive: true,
    window: last ? { start: last[0], end: last[1] } : null,
    ranges,
  }
}

/** Clamps a timestamp inside `window` (returning `window.start` for non-finite inputs). */
export const clampToWindow = (window: SeekWindow, time: number): number => {
  if (!Number.isFinite(time)) return window.start
  return Math.max(window.start, Math.min(window.end, time))
}

/** Converts a [0, 1] fraction along `window` into a timestamp. */
export const timeAtFraction = (window: SeekWindow, fraction: number): number => {
  const clamped = Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0
  return window.start + (window.end - window.start) * clamped
}

/** Maps a timestamp to a clamped [0, 1] fraction inside `window`. */
export const fractionAtTime = (window: SeekWindow, time: number): number => {
  const span = window.end - window.start
  if (!Number.isFinite(span) || span <= 0 || !Number.isFinite(time)) return 0
  return Math.max(0, Math.min(1, (time - window.start) / span))
}

/** Returns a safe target near the live edge inside `window`, leaving `margin` runway when possible. */
export const safeLiveEdge = (window: SeekWindow, margin = LIVE_EDGE_MARGIN_SECONDS): number => {
  const span = window.end - window.start
  if (!Number.isFinite(span) || span <= 0) return window.end
  const offset = Math.min(Math.max(0, margin), span / 2)
  return Math.max(window.start, window.end - offset)
}

/** Slack within `window.end` treated as being at the live edge. */
export const liveEdgeSlack = (window: SeekWindow): number => {
  const span = window.end - window.start
  if (!Number.isFinite(span) || span <= 0) return 0
  return span < 4 ? span * 0.5 : Math.min(8, Math.max(4, span * 0.02))
}

/** Returns true when `time` is within the live-edge slack of `window`. */
export const atLiveEdge = (window: SeekWindow, time: number): boolean => {
  if (!Number.isFinite(time)) return true
  return window.end - time < liveEdgeSlack(window)
}

/** Formats time behind the live edge (or `liveLabel` within 1 s of the edge, never `-0:00`). */
export const formatLiveOffset = (
  window: SeekWindow | null,
  time: number,
  liveLabel: string,
): string => {
  if (!window || window.end <= window.start || !Number.isFinite(time)) return liveLabel
  const behindSeconds = Math.floor(Math.max(0, window.end - time) + 1e-6)
  if (behindSeconds < 1) return liveLabel
  return `-${formatTime(behindSeconds)}`
}

/** Returns true if `time` falls inside any buffered range. */
export const isTimeBuffered = (
  buffered: TimeRangesLike | readonly SeekRange[] | undefined,
  time: number,
): boolean => {
  if (!Number.isFinite(time)) return false
  return normalizeSeekRanges(buffered).some(([start, end]) => start <= time && time <= end)
}

/** Returns `window.start` when a paused live playhead fell before `window.start` and left the buffer. */
export const expiredLiveResumeTime = (
  window: SeekWindow | null,
  currentTime: number,
  buffered: TimeRangesLike | readonly SeekRange[] | undefined,
): number | undefined => {
  if (!window || !Number.isFinite(currentTime) || currentTime >= window.start) return undefined
  if (isTimeBuffered(buffered, currentTime)) return undefined
  return window.start
}

/** Reads the active seek window directly from a `PlayerMedia` instance. */
export const resolveMediaSeekWindow = (
  media: Pick<PlayerMedia, 'duration' | 'seekable'> | null | undefined,
): { isLive: boolean, window: SeekWindow | null, ranges: [number, number][] } =>
  seekWindowFromRanges(media ? media.duration : 0, media?.seekable)

/** Computes clamped progress-bar fill and edge/behind status inside a live window. */
export const liveBarProgress = (
  window: SeekWindow | null,
  currentTime: number,
  options?: { seekingTo?: number, dragging?: boolean, dragFraction?: number },
): { scaleX: number, atEdge: boolean, behind: boolean } => {
  if (!window || window.end <= window.start) return { scaleX: 1, atEdge: true, behind: false }
  const activeTime = options?.seekingTo ?? currentTime
  const atEdge = atLiveEdge(window, activeTime)
  const behind = !atEdge
  if (options?.dragging && options.dragFraction !== undefined) {
    return { scaleX: Math.max(0, Math.min(1, options.dragFraction)), atEdge, behind }
  }
  if (options?.seekingTo !== undefined) {
    return { scaleX: fractionAtTime(window, options.seekingTo), atEdge, behind }
  }
  if (atEdge) return { scaleX: 1, atEdge: true, behind: false }
  return { scaleX: fractionAtTime(window, currentTime), atEdge: false, behind: true }
}

/** Clips buffered ranges to `window` and projects each onto normalized [0, 1] offsets. */
export const mapBufferedToWindow = (
  buffered: readonly SeekRange[],
  window: SeekWindow,
): [number, number][] => {
  const span = window.end - window.start
  if (!Number.isFinite(span) || span <= 0) return []
  const out: [number, number][] = []
  for (const [rawStart, rawEnd] of buffered) {
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue
    const start = Math.max(window.start, rawStart)
    const end = Math.min(window.end, rawEnd)
    if (end <= start) continue
    out.push([fractionAtTime(window, start), fractionAtTime(window, end)])
  }
  return out
}
