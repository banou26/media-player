/** Higher values put more of the slider's travel at the quiet end. */
export const VOLUME_EXPONENT = 2.0

/**
 * Slider position (0-1) to gain, on a curve that matches how loudness is perceived. In whole percents, as the slider
 * reads, so that 0% is exactly 0, for an app that keeps it too: steps of 0.05 down from 0.5 end at 7e-17.
 */
export const linearToLogVolume = (linearValue: number): number =>
  (Math.round(Math.max(0, Math.min(1, linearValue)) * 100) / 100) ** VOLUME_EXPONENT

/** Gain (0-1) back to slider position. */
export const logToLinearVolume = (logVolume: number): number =>
  Math.max(0, Math.min(1, logVolume)) ** (1 / VOLUME_EXPONENT)

/** Whether a gain reads as 0%, as does the 1e-8 that versions up to 0.10.85 set there and apps have kept. */
export const isSilent = (volume: number): boolean => logToLinearVolume(volume) < 0.005
