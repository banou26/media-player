import { afterEach, describe, expect, it } from 'vite-plus/test'

import { startPlayback } from '../../../src/lib/engine'
import { playerAssets } from '../../../src/asset-urls'
import { openFilm } from './matroska.fixture'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

/** Opens the 60 s film with nothing in it from 2 to 58 s, as two recordings joined into one file are. */
const open = async (videoDecode: 'passthrough' | 'software') => {
  const { bytes, packets, drop } = await openFilm('step-tone.mkv')
  packets.filter(({ time }) => time >= 2 && time < 58).forEach(drop)
  const stage = document.createElement('div')
  const video = document.createElement('video')
  video.muted = true
  const subtitles = document.createElement('div')
  stage.append(video, subtitles)
  document.body.append(stage)
  cleanups.push(() => stage.remove())
  const controller = await startPlayback({
    ...playerAssets, videoElement: video, subtitleContainer: subtitles, length: bytes.byteLength, videoDecode,
    read: async (offset, size) => bytes.slice(offset, offset + size).buffer,
  })
  cleanups.push(controller.destroy)
  void video.play().catch(() => {})
  return video
}

describe.each(['passthrough', 'software'] as const)('a film with a hole in it (%s)', (videoDecode) => {
  it('goes on behind the hole', async () => {
    const video = await open(videoDecode)
    await expect.poll(() => video.currentTime, { timeout: 15_000 }).toBeGreaterThan(58.5)
  }, 20_000)

  it('goes on there after a jump into it', async () => {
    const video = await open(videoDecode)
    video.currentTime = 30
    await expect.poll(() => video.currentTime, { timeout: 15_000 }).toBeGreaterThan(58.5)
  }, 20_000)
})
