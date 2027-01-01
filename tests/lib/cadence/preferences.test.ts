import { CADENCE_BUFFER_MS as UPSTREAM_BUFFER_MS, CADENCE_MOTION_BLURS as UPSTREAM_MOTION_BLURS, CADENCE_PICTURE_RATES as UPSTREAM_PICTURE_RATES } from '@banou/cadence'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import {
  animeProfile,
  clampBufferMs,
  estimateCadenceBuffer,
  readPreferences,
  resolveBufferMs,
  CADENCE_BUFFER_MS,
  CADENCE_MOTION_BLURS,
  CADENCE_PICTURE_RATES,
  savePreferences,
} from '../../../src/lib/cadence/preferences'

afterEach(() => vi.unstubAllGlobals())

it('follows each title until a viewer overrides it, preserving custom checks across a reset', () => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key), setItem: (key: string, value: string) => store.set(key, value) })
  const initial = readPreferences()
  expect(animeProfile(initial)).toBe(true)
  expect(animeProfile(initial, false)).toBe(false)
  savePreferences({ anime: false, preset: 'custom', checks: { edgeDepth: 2, shotErrorPercent: 3, frameErrorPercent: 3 } })
  expect(animeProfile(readPreferences(), true)).toBe(false)
  savePreferences({ ...readPreferences(), anime: undefined })
  expect(animeProfile(readPreferences(), true)).toBe(true)
  expect(animeProfile(readPreferences(), false)).toBe(false)
  expect(readPreferences().checks).toEqual({ edgeDepth: 2, shotErrorPercent: 3, frameErrorPercent: 3 })
})

it('ignores corrupt or unavailable preferences without discarding valid zero thresholds', () => {
  const getItem = vi.fn(() => JSON.stringify({
    anime: 'false', preset: 'force', checks: { edgeDepth: 0, blob: 'off', fallback: 'yes', x: true,
      dragged: 'shot', heldPercent: 0, shotErrorPercent: 101, frameErrorPercent: -1, independentPercent: 2.18 },
  }))
  vi.stubGlobal('localStorage', { getItem })
  expect(readPreferences()).toEqual({ preset: 'auto', checks: { dragged: 'shot', heldPercent: 0, independentPercent: 2.18 } })
  getItem.mockReturnValueOnce('{')
  expect(readPreferences()).toEqual({ preset: 'auto', checks: {} })
  getItem.mockImplementation(() => { throw new Error('blocked') })
  expect(() => savePreferences(readPreferences())).not.toThrow()
})

it('persists valid whole-ms playback buffer values and resolves defaults for missing entries', () => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key), setItem: (key: string, value: string) => store.set(key, value) })

  expect(resolveBufferMs(readPreferences())).toBe(CADENCE_BUFFER_MS.default)
  for (const ms of [100, 275, 300, 500, 1000]) {
    savePreferences({ preset: 'custom', checks: { edgeDepth: 4 }, anime: true, bufferMs: ms })
    const saved = readPreferences()
    expect(saved.bufferMs).toBe(ms)
    expect(resolveBufferMs(saved)).toBe(ms)
  }

  savePreferences({ ...readPreferences(), anime: undefined, checks: {}, preset: 'auto' })
  expect(resolveBufferMs(readPreferences())).toBe(1000)

  savePreferences({ ...readPreferences(), bufferMs: undefined })
  expect(readPreferences().bufferMs).toBeUndefined()
  expect(resolveBufferMs(readPreferences())).toBe(CADENCE_BUFFER_MS.default)
})

it('rejects non-integer and out-of-range bufferMs values without discarding valid settings', () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -100, 0, 99, 1001, 300.5, '300', true, null]) {
    const getItem = vi.fn(() => JSON.stringify({
      anime: true,
      preset: 'keep',
      checks: { dragged: 'shot' },
      bufferMs: bad,
    }))
    vi.stubGlobal('localStorage', { getItem })
    const loaded = readPreferences()
    expect(loaded).toEqual({ anime: true, preset: 'keep', checks: { dragged: 'shot' } })
    expect(resolveBufferMs(loaded)).toBe(CADENCE_BUFFER_MS.default)
  }
})

it('round trips every motion preference without tying it to a preset or buffer', () => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key), setItem: (key: string, value: string) => store.set(key, value) })
  for (const pictureRate of [30, 36, 40, 48, 60, 120] as const) {
    for (const motionBlur of ['off', 'light', 'sphinx30'] as const) {
      const chosen = { preset: 'custom' as const, checks: { edgeDepth: 12 }, bufferMs: 550, pictureRate, motionBlur }
      savePreferences(chosen)
      expect(readPreferences()).toEqual(chosen)
    }
  }
})

it('ignores invalid rate and blur settings independently, including values of the wrong type', () => {
  const profile = { preset: 'strict', checks: { heldPercent: 0 } }
  for (const pictureRate of [0, -1, 24, 60.01, 90, 240, NaN, Infinity, '60', true, null, [48]]) {
    const kept = { ...profile, motionBlur: 'sphinx30' }
    expect(readPreferences({ ...kept, pictureRate })).toEqual(kept)
  }
  for (const motionBlur of ['sphinx', 'sphinx48', 'film', 'Light', 'constructor', 0.25, ['light'], true, null]) {
    const kept = { ...profile, pictureRate: 48 }
    expect(readPreferences({ ...kept, motionBlur })).toEqual(kept)
  }
})

it('estimates the chosen number of pictures at normal speed, rounding up only the final count', () => {
  expect(estimateCadenceBuffer(300, 30)).toEqual({ frames: 9, mib: 71 })
  expect(estimateCadenceBuffer(300, 36)).toEqual({ frames: 11, mib: 87 })
  expect(estimateCadenceBuffer(300, 40)).toEqual({ frames: 12, mib: 95 })
  expect(estimateCadenceBuffer(300, 48)).toEqual({ frames: 15, mib: 119 })
  expect(estimateCadenceBuffer(300, 60)).toEqual(estimateCadenceBuffer(300))
  expect(estimateCadenceBuffer(300, 120)).toEqual({ frames: 36, mib: 285 })
})

it('clamps out-of-range bufferMs and estimates frames and memory', () => {
  expect(clampBufferMs(50)).toBe(CADENCE_BUFFER_MS.min)
  expect(clampBufferMs(275.6)).toBe(276)
  expect(clampBufferMs(1500)).toBe(CADENCE_BUFFER_MS.max)
  expect(clampBufferMs(Number.NaN)).toBe(CADENCE_BUFFER_MS.default)
  expect(clampBufferMs(Number.POSITIVE_INFINITY)).toBe(CADENCE_BUFFER_MS.default)

  expect(estimateCadenceBuffer(300)).toEqual({ frames: 18, mib: 142 })
  expect(estimateCadenceBuffer(500)).toEqual({ frames: 30, mib: 237 })
  expect(estimateCadenceBuffer(1000)).toEqual({ frames: 60, mib: 475 })
})

it('keeps local Cadence range and option constants identical to @banou/cadence', () => {
  expect(CADENCE_BUFFER_MS).toEqual(UPSTREAM_BUFFER_MS)
  expect(CADENCE_PICTURE_RATES).toEqual(UPSTREAM_PICTURE_RATES)
  expect(CADENCE_MOTION_BLURS).toEqual(UPSTREAM_MOTION_BLURS)
})
