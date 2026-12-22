import { afterEach, expect, it } from 'vite-plus/test'

import { startPlayback } from '../../../src/lib/engine'
import { playerAssets } from '../../../src/asset-urls'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

const play = async (film: string) => {
  const bytes = await (await fetch(film)).arrayBuffer()
  const video = document.createElement('video')
  video.muted = true
  const subtitles = document.createElement('div')
  document.body.append(video, subtitles)
  cleanups.push(() => { video.remove(); subtitles.remove() })
  const controller = await startPlayback({
    ...playerAssets, videoElement: video, subtitleContainer: subtitles, length: bytes.byteLength, bufferSize: 16 << 10,
    read: async (offset, size) => bytes.slice(offset, offset + size),
  })
  cleanups.push(() => controller.destroy())
  await video.play()
  video.playbackRate = 8
  return video
}

it('plays a film with 40 s from one keyframe to the next to its end', async () => {
  const video = await play('/sparse-keyframes.mkv')
  await expect.poll(() => video.ended, { timeout: 40_000 }).toBe(true)
  expect(video.currentTime).toBeCloseTo(100, 0)
})

it('plays the sound of a film to its end, long after its picture ended', async () => {
  const video = await play('/picture-ends.mkv')
  await expect.poll(() => video.ended, { timeout: 40_000 }).toBe(true)
  expect(video.currentTime).toBeCloseTo(100, 0)
})
