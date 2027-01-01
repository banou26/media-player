import type { CadenceChecks, CadenceMode, CadenceMotionBlur, CadencePictureRate } from '@banou/cadence'

export const CADENCE_BUFFER_MS = { min: 100, default: 300, max: 1000 } as const
export const CADENCE_PICTURE_RATES: readonly CadencePictureRate[] = [30, 36, 40, 48, 60, 120]
export const CADENCE_MOTION_BLURS: readonly CadenceMotionBlur[] = ['off', 'light', 'sphinx30']

/** One viewer preference per origin. The optional title hint is never saved here. */
export type Preferences = {
  anime?: boolean
  preset: Exclude<CadenceMode, object> | 'custom'
  checks: CadenceChecks
  bufferMs?: number
  pictureRate?: CadencePictureRate
  motionBlur?: CadenceMotionBlur
}

export const preference = 'media-player.cadence'
export const defaultPictureRate = 60
export const defaultMotionBlur = 'off'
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

/** Approximate RGBA8 picture storage for the requested lead at normal playback speed. */
export const estimateCadenceBuffer = (bufferMs: number, pictureRate: CadencePictureRate = defaultPictureRate): { frames: number, mib: number } => {
  const frames = Math.ceil(clampBufferMs(bufferMs) * pictureRate / 1000)
  const mib = Math.round((frames * 1920 * 1080 * 4) / (1024 * 1024))
  return { frames, mib }
}

export const storedPreferences = (storage?: Storage) => {
  try { return JSON.parse((storage ?? localStorage).getItem(key) ?? 'null') } catch { return null /* Storage may be unavailable in a frame. */ }
}

/** Ignore unknown keys and out-of-range values from older versions or damaged storage. */
export const readPreferences = (saved = storedPreferences()): Preferences => {
  const result: Preferences = { preset: 'auto', checks: {} }
  try {
    if (typeof saved?.anime === 'boolean') result.anime = saved.anime
    if (['auto', 'strict', 'original', 'keep', 'custom'].includes(saved?.preset)) result.preset = saved.preset
    if (isValidBufferMs(saved?.bufferMs)) result.bufferMs = saved.bufferMs
    if (CADENCE_PICTURE_RATES.includes(saved?.pictureRate)) result.pictureRate = saved.pictureRate
    if (CADENCE_MOTION_BLURS.includes(saved?.motionBlur)) result.motionBlur = saved.motionBlur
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
