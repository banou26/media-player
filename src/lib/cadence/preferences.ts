import type { CadenceChecks, CadenceMode } from '@banou/cadence'

/** One viewer preference per origin. The optional title hint is never saved here. */
export type Preferences = {
  anime?: boolean
  preset: Exclude<CadenceMode, object> | 'custom'
  checks: CadenceChecks
}

export const preference = 'media-player.cadence'
const key = preference + '.settings'
const actions = ['edge', 'blob', 'stuck', 'torn', 'carried', 'dragged']
const percentages = ['frameErrorPercent', 'shotErrorPercent', 'independentPercent', 'heldPercent', 'reversedPercent']

/** Ignore unknown keys and out-of-range values from older versions or damaged storage. */
export const readPreferences = (): Preferences => {
  const result: Preferences = { preset: 'auto', checks: {} }
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (typeof saved?.anime === 'boolean') result.anime = saved.anime
    if (['auto', 'strict', 'original', 'keep', 'custom'].includes(saved?.preset)) result.preset = saved.preset
    result.checks = Object.fromEntries(Object.entries(saved?.checks ?? {}).filter(([name, value]) => {
      if (actions.includes(name)) return value === 'skip' || value === 'shot' || value === 'keep'
      if (name === 'fallback' || name === 'dragEverywhere') return typeof value === 'boolean'
      if (typeof value !== 'number' || !Number.isFinite(value)) return false
      if (name === 'edgeDepth') return Number.isInteger(value) && value >= 1 && value <= 32
      return percentages.includes(name) && value >= 0 && value <= 100
    }))
  } catch { /* Storage may be unavailable in a frame. */ }
  return result
}

/** Persist only the manual override and Cadence controls. In-memory changes also work in a private frame. */
export const savePreferences = (settings: Preferences) => {
  try { localStorage.setItem(key, JSON.stringify(settings)) } catch { /* Session only. */ }
}

/** Preserve the original anime setting when a local file has no catalogue hint. */
export const animeProfile = (settings: Preferences, hint?: boolean) => settings.anime ?? hint ?? true
