import type { CadenceChecks, CadenceMode } from '@banou/cadence'

import { CADENCE_BUFFER_MS } from '@banou/cadence'

/** One viewer preference per origin. The optional title hint is never saved here. */
export type Preferences = {
  anime?: boolean
  preset: Exclude<CadenceMode, object> | 'custom'
  checks: CadenceChecks
  bufferMs?: number
}

export const preference = 'media-player.cadence'
const key = preference + '.settings'
const actions = ['edge', 'blob', 'stuck', 'torn', 'carried', 'dragged']
const percentages = ['frameErrorPercent', 'shotErrorPercent', 'independentPercent', 'heldPercent', 'reversedPercent']

const isValidBufferMs = (value: unknown): value is number =>
  typeof value === 'number'
  && Number.isFinite(value)
  && Number.isInteger(value)
  && value >= CADENCE_BUFFER_MS.min
  && value <= CADENCE_BUFFER_MS.max

/** Round and clamp any finite millisecond target into the supported worker-to-page buffer range. */
export const clampBufferMs = (value: number): number => {
  if (!Number.isFinite(value)) return CADENCE_BUFFER_MS.default
  return Math.min(CADENCE_BUFFER_MS.max, Math.max(CADENCE_BUFFER_MS.min, Math.round(value)))
}

/** Effective worker-to-page buffer target in whole milliseconds. */
export const resolveBufferMs = (settings: Pick<Preferences, 'bufferMs'>): number =>
  isValidBufferMs(settings.bufferMs) ? settings.bufferMs : CADENCE_BUFFER_MS.default

/** Concise worst-case 1080p60 RGBA8 decode/worker-to-page buffer estimate for a target window in ms. */
export const estimateCadenceBuffer = (bufferMs: number): { frames: number, mib: number } => {
  const ms = clampBufferMs(bufferMs)
  const frames = Math.ceil(ms * 0.06)
  const mib = Math.round((frames * 1920 * 1080 * 4) / (1024 * 1024))
  return { frames, mib }
}

const stored = () => {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') } catch { return null /* Storage may be unavailable in a frame. */ }
}

/** Ignore unknown keys and out-of-range values from older versions or damaged storage. */
export const readPreferences = (saved = stored()): Preferences => {
  const result: Preferences = { preset: 'auto', checks: {} }
  try {
    if (typeof saved?.anime === 'boolean') result.anime = saved.anime
    if (['auto', 'strict', 'original', 'keep', 'custom'].includes(saved?.preset)) result.preset = saved.preset
    if (isValidBufferMs(saved?.bufferMs)) result.bufferMs = saved.bufferMs
    result.checks = Object.fromEntries(Object.entries(saved?.checks ?? {}).filter(([name, value]) => {
      if (actions.includes(name)) return value === 'skip' || value === 'shot' || value === 'keep'
      if (name === 'fallback' || name === 'dragEverywhere') return typeof value === 'boolean'
      if (typeof value !== 'number' || !Number.isFinite(value)) return false
      if (name === 'edgeDepth') return Number.isInteger(value) && value >= 1 && value <= 32
      return percentages.includes(name) && value >= 0 && value <= 100
    }))
  } catch { /* Damaged. */ }
  return result
}

/** Persist only the manual override and Cadence controls. In-memory changes also work in a private frame. */
export const savePreferences = (settings: Preferences) => {
  try { localStorage.setItem(key, JSON.stringify(settings)) } catch { /* Session only. */ }
}

/** Preserve the original anime setting when a local file has no catalogue hint. */
export const animeProfile = (settings: Preferences, hint?: boolean) => settings.anime ?? hint ?? true
