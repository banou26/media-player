/** Higher values put more of the slider's travel at the quiet end. */
export const VOLUME_EXPONENT = 2.0

/**
 * Slider position (0-1) to gain, on a curve that matches how loudness is perceived. In whole percents, as the slider
 * reads: steps of 0.05 down from 0.5 end at 7e-17, and only a volume of exactly 0 counts as silent.
 */
export const linearToLogVolume = (linearValue: number): number =>
  (Math.round(Math.max(0, Math.min(1, linearValue)) * 100) / 100) ** VOLUME_EXPONENT

/** Gain (0-1) back to slider position. */
export const logToLinearVolume = (logVolume: number): number =>
  Math.max(0, Math.min(1, logVolume)) ** (1 / VOLUME_EXPONENT)
