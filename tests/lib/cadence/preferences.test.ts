import { afterEach, expect, it, vi } from 'vite-plus/test'
import { animeProfile, readPreferences, savePreferences } from '../../../src/lib/cadence/preferences'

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
