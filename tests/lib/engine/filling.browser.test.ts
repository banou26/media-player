import { afterEach, expect, it } from 'vite-plus/test'

import { isFilling, startPlayback } from '../../../src/lib/engine/playback'
import { playerAssets } from '../../../src/asset-urls'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

const { appendBuffer } = SourceBuffer.prototype

/** What the browser does with each piece past the first five seconds. */
const pastFiveSeconds = (append: (buffer: SourceBuffer) => void) => {
  SourceBuffer.prototype.appendBuffer = function (data) {
    if (this.buffered.length && this.buffered.end(0) > 5) append(this)
    else appendBuffer.call(this, data)
  }
  cleanups.push(() => { SourceBuffer.prototype.appendBuffer = appendBuffer })
}

/** A minute of film, and a source that takes longer for a piece than passes between two of them. */
const start = async (videoDecode: 'auto' | 'software' = 'auto') => {
  const bytes = await (await fetch('/normalizer-aac.mp4')).arrayBuffer()
  const video = document.createElement('video')
  video.muted = true
  const subtitles = document.createElement('div')
  document.body.append(video, subtitles)
  cleanups.push(() => { video.remove(); subtitles.remove() })
  const controller = await startPlayback({
    ...playerAssets, videoElement: video, subtitleContainer: subtitles, length: bytes.byteLength, bufferSize: 65_536, videoDecode,
    read: async (offset, size) => {
      await new Promise((resolve) => setTimeout(resolve, 150))
      return bytes.slice(offset, offset + size)
    },
  })
  cleanups.push(() => controller.destroy())
  return { video, controller, loaded: () => video.buffered.end(video.buffered.length - 1) }
}

it('fills its buffer until half a minute is ahead or the end is there, and again after a move', async () => {
  const { video, controller, loaded } = await start()
  const filling = expect.poll(() => isFilling(video), { timeout: 20_000 })
  expect(isFilling(video)).toBe(true)
  await filling.toBe(false)
  expect(loaded()).toBeGreaterThanOrEqual(30)

  video.currentTime = 50
  await new Promise((resolve) => video.addEventListener('seeking', resolve, { once: true }))
  expect(isFilling(video)).toBe(true)
  await filling.toBe(false)
  expect(loaded()).toBeGreaterThan(59)

  video.currentTime = 40
  await filling.toBe(true)
  controller.destroy()
  expect(isFilling(video)).toBe(false)
}, 60_000)

it.each<[string, () => void]>([
  ['has no more room', () => pastFiveSeconds(() => { throw new DOMException('The SourceBuffer is full', 'QuotaExceededError') })],
  ['cannot decode the film', () => pastFiveSeconds((buffer) => appendBuffer.call(buffer, new Uint8Array(1000)))],
  ['is an iPhone\'s, which asks for no more', () => {
    Object.defineProperty(MediaSource.prototype, 'streaming', {
      configurable: true,
      get(this: MediaSource) { return !this.sourceBuffers[0]?.buffered.length },
    })
    cleanups.push(() => { delete (MediaSource.prototype as { streaming?: boolean }).streaming })
  }],
])('rests with a few seconds ahead in a browser that %s', async (_, limit) => {
  limit()
  const { video, loaded } = await start()
  expect(isFilling(video)).toBe(true)
  await expect.poll(() => isFilling(video), { timeout: 20_000 }).toBe(false)
  if (!video.error) expect(loaded()).toBeLessThan(15)
}, 30_000)

it('rests in a film whose picture the player decodes itself', async () => {
  const { video } = await start('software')
  expect(isFilling(video)).toBe(true)
  await expect.poll(() => isFilling(video), { timeout: 20_000 }).toBe(false)
}, 30_000)
