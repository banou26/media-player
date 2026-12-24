import { afterEach, expect, it } from 'vite-plus/test'

import { startPlayback } from '../../../src/lib/engine'
import { LABELS } from '../../../src/lib/labels'
import { playerAssets } from '../../../src/asset-urls'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

/** Opens a film paused. Each read asks `fails` first, and fails with the error it gives. */
const open = async (
  film: string, bufferSize: number, fails: (offset: number) => boolean | Error, videoDecode: 'auto' | 'software' = 'auto',
) => {
  const bytes = await (await fetch(film)).arrayBuffer()
  const video = document.createElement('video')
  video.muted = true
  const subtitles = document.createElement('div')
  document.body.append(video, subtitles)
  cleanups.push(() => { video.remove(); subtitles.remove() })
  const told: string[] = []
  let failed = 0
  let [from, to] = [0, 0]
  const controller = await startPlayback({
    ...playerAssets, videoElement: video, subtitleContainer: subtitles, length: bytes.byteLength, bufferSize, videoDecode,
    onError: (error) => told.push(((error as Error).cause as Error).message),
    onRecovered: () => told.push('recovered'),
    read: async (offset, size) => {
      await new Promise((resolve) => setTimeout(resolve, 30))
      const failure = fails(offset)
      if (!failure) return bytes.slice(offset, offset + size)
      to = performance.now()
      if (!failed++) from = to
      throw failure === true ? new TypeError('Failed to fetch') : failure
    },
  })
  cleanups.push(() => controller.destroy())
  return {
    video, told, failed: () => failed, failedFor: () => to - from,
    loaded: () => video.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0,
  }
}

it.each([
  ['reads its last piece again', 16 << 10],
  ['still has its last piece', 70 << 10],
])('plays on once the network is back, and tells of it only while the film stands still, where libav %s', async (_, bufferSize) => {
  let away = false
  const { video, told, failedFor, loaded } = await open('/step-tone.mkv', bufferSize, () => away)
  await expect.poll(loaded).toBeGreaterThan(8)
  away = true
  await video.play()
  // twice as long as before it is told of a film that stands still
  await expect.poll(failedFor).toBeGreaterThan(2_000)
  expect(told).toEqual([])

  const end = loaded()
  video.currentTime = end - 0.5
  await expect.poll(() => told).toEqual(['Failed to fetch'])
  expect(video.currentTime).toBeGreaterThan(end - 0.5)
  await expect.poll(failedFor).toBeGreaterThan(failedFor() + 1_500)
  expect(told).toEqual(['Failed to fetch'])
  away = false
  await expect.poll(() => video.currentTime).toBeGreaterThan(end + 1)
  // where the first piece does not last long
  video.playbackRate = 4
  video.currentTime = 50.5
  await expect.poll(() => video.currentTime).toBeGreaterThan(52)
  expect(told).toEqual(['Failed to fetch', 'recovered'])
})

it('says nothing of reads that fail for a moment, not even where the film waits for them', async () => {
  let until = 0
  const { video, told, failed, loaded } = await open('/step-tone.mkv', 16 << 10, () => performance.now() < until)
  await expect.poll(loaded).toBeGreaterThan(2)
  until = performance.now() + 500
  video.currentTime = 50
  await video.play()
  await expect.poll(() => video.currentTime).toBeGreaterThan(50.5)
  expect(failed()).toBeGreaterThan(0)
  expect(told).toEqual([])
})

it('takes back what it told once the viewer goes to a place that has loaded', async () => {
  let away = false
  const { video, told, loaded } = await open('/step-tone.mkv', 16 << 10, () => away)
  await expect.poll(loaded).toBeGreaterThan(8)
  away = true
  video.currentTime = 50
  await expect.poll(() => told).toEqual(['Failed to fetch'])
  video.currentTime = 1
  await expect.poll(() => told).toEqual(['Failed to fetch', 'recovered'])
})

it('tells of a picture that stands still, though its sound plays on', async () => {
  let away = false
  const { video, told, loaded } = await open('/step-tone.mkv', 16 << 10, () => away, 'software')
  await expect.poll(loaded).toBeGreaterThan(8)
  await video.play()
  away = true
  await expect.poll(() => told).toEqual(['Failed to fetch'])
  expect(video.readyState).toBeGreaterThan(2)
})

it('plays on from a jump made while the network was away', async () => {
  let away = false
  const { video, told, failed, loaded } = await open('/step-tone.mkv', 16 << 10, () => away)
  await expect.poll(loaded).toBeGreaterThan(2)
  away = true
  video.currentTime = 50
  await expect.poll(() => told).toEqual(['Failed to fetch'])
  const before = failed()
  await expect.poll(failed).toBeGreaterThan(before)
  away = false
  await video.play()
  await expect.poll(() => video.currentTime).toBeGreaterThan(50.5)
})

it('reaches the end of a film after one read failed on the way', async () => {
  let done = false
  const { video, failed } = await open('/test-video.mkv', 4 << 10, (offset) => {
    if (done || offset < 40_000) return false
    done = true
    return true
  })
  await video.play()
  video.playbackRate = 4
  await expect.poll(() => video.ended).toBe(true)
  expect(video.duration).toBeCloseTo(5, 0)
  expect(failed()).toBe(1)
})

it('opens a film though reads of its beginning fail', async () => {
  let asked = 0
  const { failed, loaded } = await open('/step-tone.mkv', 16 << 10, () => ++asked < 3)
  await expect.poll(loaded).toBeGreaterThan(2)
  expect(failed()).toBe(2)
})

it('waits for a server that is busy while a film is opened', async () => {
  // longer than any other failure is waited out
  let until: number | undefined
  const { loaded } = await open('/step-tone.mkv', 16 << 10, () =>
    performance.now() < (until ??= performance.now() + 4_000) && Object.assign(new Error('HTTP 503'), { status: 503 }))
  await expect.poll(loaded).toBeGreaterThan(2)
})

it.each([
  ['cannot be read at all', '/step-tone.mkv', true],
  ['is something else', '/player.webmanifest', false],
])('says so when a film %s', async (_, film, fails) => {
  let asked = 0
  await expect(open(film, 16 << 10, () => ++asked > 0 && fails)).rejects.toMatchObject({ label: LABELS.readFailed })
  expect(asked).toBeLessThan(10)
})
