import type { PlaybackOptions } from '../../../src/lib/engine'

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

const slowly = () => new Promise((resolve) => setTimeout(resolve, 150))

/** A minute of film, and a source that takes longer for a piece than passes between two of them, or as long as `wait` does. */
const start = async (videoDecode: 'auto' | 'software' = 'auto', wait: () => unknown = slowly, options: Pick<Partial<PlaybackOptions>, 'length' | 'loadAhead'> = {}) => {
  const bytes = await (await fetch('/normalizer-aac.mp4')).arrayBuffer()
  const video = document.createElement('video')
  video.muted = true
  const subtitles = document.createElement('div')
  document.body.append(video, subtitles)
  cleanups.push(() => { video.remove(); subtitles.remove() })
  const controller = await startPlayback({
    ...playerAssets, videoElement: video, subtitleContainer: subtitles, length: bytes.byteLength, bufferSize: 65_536, videoDecode,
    read: async (offset, size) => {
      await wait()
      return bytes.slice(offset, offset + size)
    },
    ...options,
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

it('loads as far ahead as it is asked to, but lets others read once half a minute is there', async () => {
  let seconds = 45
  const { video, loaded } = await start('auto', slowly, { loadAhead: () => seconds })
  await expect.poll(() => isFilling(video), { timeout: 20_000, interval: 20 }).toBe(false)
  expect(loaded()).toBeGreaterThanOrEqual(30)
  expect(loaded()).toBeLessThan(40)
  await expect.poll(loaded, { timeout: 20_000 }).toBeGreaterThanOrEqual(45)

  // what is there stays, and is played before more is loaded
  seconds = 30
  video.currentTime = 10
  await new Promise((resolve) => setTimeout(resolve, 1000))
  expect(loaded()).toBeGreaterThanOrEqual(45)
  expect(loaded()).toBeLessThan(50)
}, 60_000)

// by its size alone: a minute of it has 60 seconds in 150 MB, or in 600
it.each([[150e6, 40], [600e6, 30]])('loads no more than 100 MB ahead, unless half a minute is more (%d bytes)', async (length, seconds) => {
  const { loaded } = await start('auto', () => {}, { length, loadAhead: () => 60 })
  await expect.poll(loaded, { timeout: 20_000 }).toBeGreaterThanOrEqual(seconds)
  await new Promise((resolve) => setTimeout(resolve, 1000))
  expect(loaded()).toBeLessThan(seconds + 5)
}, 40_000)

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

it('has a source that gives at once for itself after a read has failed', async () => {
  const filling: boolean[] = []
  const { video } = await start('auto', () => {
    if (filling.push(isFilling(document.querySelector('video')!)) === 8) throw new TypeError('Failed to fetch')
  })
  await expect.poll(() => filling.length).toBeGreaterThan(12)
  await expect.poll(() => isFilling(video)).toBe(false)
  expect(filling.slice(4, 8)).not.toContain(true)
  expect(filling.slice(8)).not.toContain(false)
})

it('rests once the decoder of a film cannot be loaded', async () => {
  const video = document.createElement('video')
  const opened = startPlayback({
    // no script, so no worker comes of it. For a missing file Vite's server gives the page
    ...playerAssets, libavWorkerUrl: '/favicon.ico', videoElement: video, subtitleContainer: document.createElement('div'),
    length: 1, read: async () => new ArrayBuffer(0),
  })
  expect(isFilling(video)).toBe(true)
  await expect(opened).rejects.toThrow('could not be loaded')
  expect(isFilling(video)).toBe(false)
})

it('rests in a film whose picture the player decodes itself', async () => {
  const { video } = await start('software')
  expect(isFilling(video)).toBe(true)
  await expect.poll(() => isFilling(video), { timeout: 20_000 }).toBe(false)
}, 30_000)
