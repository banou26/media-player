import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'

import { startPlayback } from '../../../src/lib/engine'
import { playerAssets } from '../../../src/asset-urls'

const MINUTE_FILE = '/picture-time.mkv'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

/** When the browser refuses an append, as Chrome does from about 150 MB of video that it cannot drop itself. */
let refuse: (buffered: TimeRanges) => boolean
let refusals: number
/** `run` is where the film loaded at the playhead ended when this was removed. */
let removed: { start: number, end: number, playhead: number, run: number }[]

const spanOf = (ranges: TimeRanges) =>
  Array.from({ length: ranges.length }, (_, i) => ranges.end(i) - ranges.start(i)).reduce((sum, span) => sum + span, 0)

const start = async () => {
  const size = Number((await fetch(MINUTE_FILE, { method: 'HEAD' })).headers.get('content-length'))
  expect(size, 'run `node scripts/fixture.mjs` to generate the test media').toBeGreaterThan(0)
  const video = document.createElement('video')
  video.muted = true
  const subtitles = document.createElement('div')
  document.body.append(video, subtitles)
  cleanups.push(() => { video.remove(); subtitles.remove() })

  const loadedFrom = (time: number) => {
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= time && time < video.buffered.end(i)) return video.buffered.end(i) - time
    }
    return 0
  }

  const { appendBuffer, remove } = SourceBuffer.prototype
  SourceBuffer.prototype.appendBuffer = function (data) {
    if (refuse(this.buffered)) {
      refusals++
      throw new DOMException('The SourceBuffer is full', 'QuotaExceededError')
    }
    return appendBuffer.call(this, data)
  }
  SourceBuffer.prototype.remove = function (from, to) {
    removed.push({ start: from, end: to, playhead: video.currentTime, run: video.currentTime + loadedFrom(video.currentTime) })
    return remove.call(this, from, to)
  }
  cleanups.push(() => Object.assign(SourceBuffer.prototype, { appendBuffer, remove }))

  const runs: number[] = []
  const errors: unknown[] = []
  const controller = await startPlayback({
    videoElement: video,
    subtitleContainer: subtitles,
    length: size,
    bufferSize: 16_384,
    read: async (offset, length) =>
      (await fetch(MINUTE_FILE, { headers: { range: `bytes=${offset}-${Math.min(offset + length, size) - 1}` } })).arrayBuffer(),
    ...playerAssets,
    onError: (error) => errors.push(error),
    onOutput: (output) => { if (output.type === 'run') runs.push(output.from) },
  })
  cleanups.push(() => controller.destroy())
  return { video, controller, runs, errors, loadedFrom }
}

describe('a browser that refuses more film', () => {
  beforeEach(() => {
    refuse = () => false
    refusals = 0
    removed = []
  })

  it('keeps what continues the film, and loads on as playback makes room', async () => {
    refuse = (buffered) => spanOf(buffered) >= 25
    const { video, runs, errors, loadedFrom } = await start()
    await expect.poll(() => refusals, { timeout: 20_000 }).toBeGreaterThan(0)
    video.playbackRate = 4
    await video.play()
    await expect.poll(() => video.currentTime, { timeout: 20_000 }).toBeGreaterThan(14)

    expect(loadedFrom(video.currentTime)).toBeGreaterThan(14)
    expect(removed.filter(({ start, end, playhead, run }) => end > playhead && start < run)).toEqual([])
    expect(runs, 'the reader went back for film that was loaded').toEqual([0])
    expect(errors).toEqual([])
  }, 60_000)

  // Firefox drops nothing ahead of the playhead by itself, and a step back lands in the gap it made behind it
  it.each([0.6, 3, 8])('plays on after a step back to %s s before what is loaded', async (gap) => {
    refuse = (buffered) => spanOf(buffered) >= 25
    const { video, controller, errors, loadedFrom } = await start()
    await expect.poll(() => refusals, { timeout: 20_000 }).toBeGreaterThan(0)
    video.playbackRate = 4
    await video.play()
    await expect.poll(() => video.currentTime, { timeout: 20_000 }).toBeGreaterThan(20)
    video.playbackRate = 1
    const target = video.buffered.start(0) - gap
    expect(target).toBeGreaterThan(0)
    await controller.prepareSeek(target)
    video.currentTime = target
    await expect.poll(() => video.currentTime, { timeout: 8_000 }).toBeGreaterThan(target + 2)
    expect(loadedFrom(video.currentTime)).toBeGreaterThan(3)
    expect(errors).toEqual([])
  }, 60_000)

  it('drops a separate range further on instead', async () => {
    const { video, runs, errors, loadedFrom } = await start()
    await expect.poll(() => loadedFrom(0), { timeout: 20_000 }).toBeGreaterThan(5)
    video.currentTime = 45
    await expect.poll(() => loadedFrom(45), { timeout: 20_000 }).toBeGreaterThan(10)
    video.currentTime = 20
    await expect.poll(() => loadedFrom(20), { timeout: 20_000 }).toBeGreaterThan(5)
    const island = video.buffered.start(video.buffered.length - 1)
    expect(island).toBeGreaterThan(35)
    removed = []
    refuse = (buffered) => buffered.end(buffered.length - 1) > island

    await expect.poll(() => refusals, { timeout: 20_000 }).toBeGreaterThan(0)
    refuse = () => false
    await expect.poll(() => loadedFrom(20), { timeout: 20_000 }).toBeGreaterThan(26)
    const [cut, ...more] = removed.filter(({ end, playhead }) => end > playhead)
    expect(more).toEqual([])
    expect(cut!.start).toBeGreaterThanOrEqual(cut!.run)
    expect(cut!.start).toBeLessThanOrEqual(island)
    expect(runs.length, 'the reader went back for film that was loaded').toBe(3)
    expect(errors).toEqual([])
  }, 90_000)

  it('tries the first piece after a seek again instead of reporting it', async () => {
    const { video, runs, errors, loadedFrom } = await start()
    await expect.poll(() => loadedFrom(0), { timeout: 20_000 }).toBeGreaterThan(25)
    refuse = () => refusals === 0
    video.currentTime = 50
    await expect.poll(() => loadedFrom(50), { timeout: 20_000 }).toBeGreaterThan(5)
    expect(refusals).toBe(1)
    expect(runs.length).toBe(2)
    expect(errors).toEqual([])
  }, 60_000)

  it('keeps a short stretch that is loaded where the playhead goes', async () => {
    const { video, errors, loadedFrom } = await start()
    // two seconds from 20 on, then the reader goes elsewhere
    refuse = () => loadedFrom(20) > 2
    video.currentTime = 20
    await expect.poll(() => loadedFrom(20), { timeout: 20_000 }).toBeGreaterThan(2)
    refuse = () => false
    video.currentTime = 45
    await expect.poll(() => loadedFrom(45), { timeout: 20_000 }).toBeGreaterThan(10)
    refuse = (buffered) => spanOf(buffered) >= 10
    refusals = 0
    removed = []
    video.currentTime = 21.5
    await expect.poll(() => refusals, { timeout: 20_000 }).toBeGreaterThan(0)
    await expect.poll(() => loadedFrom(21.5), { timeout: 20_000 }).toBeGreaterThan(3)
    expect(removed.length).toBeGreaterThan(0)
    expect(removed.filter(({ start, end, playhead, run }) => end > playhead && start < run)).toEqual([])
    expect(errors).toEqual([])
  }, 90_000)

  it('leaves everything loaded while a step back is prepared, and loads the rest once it is there', async () => {
    const { video, controller, errors, loadedFrom } = await start()
    video.currentTime = 45
    await expect.poll(() => loadedFrom(45), { timeout: 20_000 }).toBeGreaterThan(10)
    const before = loadedFrom(45)
    removed = []
    // the second piece at the target does not fit until the playhead has left
    refuse = (buffered) => buffered.start(0) < 15 && video.currentTime > 40
    refusals = 0
    await controller.prepareSeek(10)
    expect(refusals).toBeGreaterThan(0)
    expect(removed).toEqual([])
    expect(loadedFrom(45)).toBe(before)
    expect(video.buffered.start(0)).toBeLessThanOrEqual(10)
    video.currentTime = 10
    await expect.poll(() => loadedFrom(10), { timeout: 20_000 }).toBeGreaterThan(5)
    expect(errors).toEqual([])
  }, 60_000)
})
