import { server } from 'vite-plus/test/browser'

const canvas = document.createElement('canvas')
canvas.width = 64
canvas.height = 36
// WebKit on a Mac shows a film's greys a little differently
const LEVELS = server.browser === 'webkit' ? [14, 33, 50, 66, 82, 97, 110, 124, 138, 152, 165, 178, 191, 204, 216, 229]
  : Array.from({ length: 16 }, (_, i) => 16 + 14 * i)

/** The number that the frame on screen paints in the films of `frameStepFixture`: the one nearest to `near` with its low 8 bits. */
export const painted = (video: HTMLVideoElement, near: number) => {
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.drawImage(video, 0, 0, 64, 36)
  const level = (x: number) => {
    const value = context.getImageData(x, 18, 1, 1).data[0]!
    return LEVELS.reduce((best, other, i) => (Math.abs(other - value) < Math.abs(LEVELS[best]! - value) ? i : best), 0)
  }
  const low = level(48) * 16 + level(16)
  return low + 256 * Math.round((near - low) / 256)
}
