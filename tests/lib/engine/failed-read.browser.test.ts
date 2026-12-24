import { afterEach, expect, it } from 'vite-plus/test'

import { startPlayback } from '../../../src/lib/engine'
import { LABELS } from '../../../src/lib/labels'
import { playerAssets } from '../../../src/asset-urls'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

/** Opens a film paused. Each read asks `fails` first, and fails with the error it gives. */
const open = async (film: string, bufferSize: number, fails: (offset: number) => boolean | Error) => {
  const bytes = await (await fetch(film)).arrayBuffer()
  const video = document.createElement('video')
  video.muted = true
  const subtitles = document.createElement('div')
  document.body.append(video, subtitles)
  cleanups.push(() => { video.remove(); subtitles.remove() })
  const told: string[] = []
  let failed = 0
  const controller = await startPlayback({
    ...playerAssets, videoElement: video, subtitleContainer: subtitles, length: bytes.byteLength, bufferSize,
    onError: () => told.push('error'),
    onRecovered: () => told.push('recovered'),
    read: async (offset, size) => {
      await new Promise((resolve) => setTimeout(resolve, 30))
      const failure = fails(offset)
      if (!failure) return bytes.slice(offset, offset + size)
      failed++
      throw failure === true ? new TypeError('Failed to fetch') : failure
    },
  })
  cleanups.push(() => controller.destroy())
  return { video, told, failed: () => failed, loaded: () => video.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0 }
}

it('loads on once the network is back, and tells of it only when it stays away', async () => {
  let away = false
  const { told, failed, loaded } = await open('/step-tone.mkv', 16 << 10, () => away)
  const goesOn = async () => {
    const before = loaded()
    expect(before).toBeLessThan(25)
    away = false
    await expect.poll(loaded).toBeGreaterThan(before + 4)
  }
  await expect.poll(loaded).toBeGreaterThan(2)
  away = true
  await expect.poll(failed).toBeGreaterThan(0)
  await goesOn()
  expect(told).toEqual([])
  away = true
  await expect.poll(() => told).toEqual(['error'])
  await goesOn()
  expect(told).toEqual(['error', 'recovered'])
})

it('plays on from a jump made while the network was away', async () => {
  let away = false
  const { video, told, failed, loaded } = await open('/step-tone.mkv', 16 << 10, () => away)
  await expect.poll(loaded).toBeGreaterThan(2)
  away = true
  video.currentTime = 50
  await expect.poll(() => told).toEqual(['error'])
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
  const from = performance.now()
  const { loaded } = await open('/step-tone.mkv', 16 << 10, () =>
    performance.now() - from < 6_000 && Object.assign(new Error('HTTP 503'), { status: 503 }))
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
