import { afterEach, expect, it, vi } from 'vite-plus/test'

import { startPlayback } from '../../../src/lib/engine'
import { playerAssets } from '../../../src/asset-urls'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

/** Seconds of film loaded at its first picture. Its pieces are a second long, and so is what each read holds. */
const loadedAtFirstPicture = async (
  { autoplay, readMs, hangs = () => false }: { autoplay: boolean, readMs: number, hangs?: (offset: number) => boolean },
) => {
  const bytes = await (await fetch('/test-video.mkv')).arrayBuffer()
  const video = document.createElement('video')
  video.muted = true
  video.autoplay = autoplay
  const subtitles = document.createElement('div')
  document.body.append(video, subtitles)
  cleanups.push(() => { video.remove(); subtitles.remove() })
  const loaded = new Promise<number>((resolve) => {
    video.addEventListener('loadeddata', () => resolve(video.buffered.end(0)), { once: true })
  })
  // ten times as fast for the test as for the player
  const now = performance.now.bind(performance)
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() * 10)
  cleanups.push(() => clock.mockRestore())
  const controller = await startPlayback({
    ...playerAssets, videoElement: video, subtitleContainer: subtitles, length: bytes.byteLength, bufferSize: 16 << 10,
    read: async (offset, size) => {
      await new Promise((resolve) => setTimeout(resolve, hangs(offset) ? 60_000 : readMs / 10))
      return bytes.slice(offset, offset + size)
    },
  })
  cleanups.push(() => controller.destroy())
  return loaded
}

it('starts on a slow line with enough loaded to go on until the next piece is there', async () => {
  expect(await loadedAtFirstPicture({ autoplay: true, readMs: 800 })).toBeGreaterThan(1.6)
}, 30_000)

it('starts with what is there after ten seconds, on a line that is much too slow for the film', async () => {
  expect(await loadedAtFirstPicture({ autoplay: true, readMs: 4_000 })).toBeLessThan(4)
}, 30_000)

it('shows the first picture of a paused film without waiting for more', async () => {
  expect(await loadedAtFirstPicture({ autoplay: false, readMs: 800 })).toBeLessThan(1.5)
}, 30_000)

it('starts with what is there after ten seconds when the next read hangs', async () => {
  // past the first second of the film, and before the index at its end
  const hangs = (offset: number) => offset > 32_000 && offset < 70_000
  expect(await loadedAtFirstPicture({ autoplay: true, readMs: 800, hangs })).toBeLessThan(1.5)
})
