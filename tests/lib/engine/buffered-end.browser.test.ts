import { afterEach, expect, it } from 'vite-plus/test'

import { playerAssets } from '../../../src/asset-urls'
import { startPlayback } from '../../../src/lib/engine/playback'

const FIXTURE = '/step-tone.mkv'

type RecordedOutput =
  | { type: 'init' }
  | { type: 'run', pts: number, from: number, bufferedEnd?: { from: number, to: number } }
  | { type: 'fragment', byteLength: number }
  | { type: 'end' }
  | { type: 'buffered-end', from: number, to: number }

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

const bufferedRanges = (video: HTMLVideoElement) =>
  [...Array(video.buffered.length)].map((_, i) => [video.buffered.start(i), video.buffered.end(i)] as const)

const seekToAndWait = (video: HTMLVideoElement, time: number) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`seek to ${time} timed out`)), 10_000)
    video.addEventListener('seeked', () => { clearTimeout(timer); resolve() }, { once: true })
    video.currentTime = time
  })

const open = async (options?: { bufferedEnd?: boolean, captureSourceBuffer?: (sb: SourceBuffer) => void }) => {
  const size = Number((await fetch(FIXTURE, { method: 'HEAD' })).headers.get('content-length'))
  expect(size, 'run `node scripts/fixture.mjs` to generate the test media').toBeGreaterThan(0)
  const video = document.createElement('video')
  video.muted = true
  const subtitles = document.createElement('div')
  document.body.append(video, subtitles)

  if (options?.captureSourceBuffer) {
    const nativeAddSourceBuffer = MediaSource.prototype.addSourceBuffer
    const capture = options.captureSourceBuffer
    MediaSource.prototype.addSourceBuffer = function (this: MediaSource, type: string) {
      const sb = nativeAddSourceBuffer.call(this, type)
      capture(sb)
      return sb
    }
    cleanups.push(() => { MediaSource.prototype.addSourceBuffer = nativeAddSourceBuffer })
  }

  let reads = 0
  const events: RecordedOutput[] = []
  const controller = await startPlayback({
    videoElement: video,
    subtitleContainer: subtitles,
    length: size,
    bufferSize: 32_768,
    read: async (offset, length) => {
      reads++
      const end = Math.min(offset + length, size) - 1
      if (end < offset) return new ArrayBuffer(0)
      return (await fetch(FIXTURE, { headers: { range: `bytes=${offset}-${end}` } })).arrayBuffer()
    },
    bufferedEnd: options?.bufferedEnd,
    onOutput: (output) => {
      if (output.type === 'init') events.push({ type: 'init' })
      else if (output.type === 'run') events.push({ type: 'run', pts: output.pts, from: output.from, ...(output.bufferedEnd ? { bufferedEnd: output.bufferedEnd } : {}) })
      else if (output.type === 'fragment') events.push({ type: 'fragment', byteLength: output.data.byteLength })
      else if (output.type === 'end') events.push({ type: 'end' })
      else if (output.type === 'buffered-end') events.push({ type: 'buffered-end', from: output.from, to: output.to })
    },
    ...playerAssets,
  })
  cleanups.push(() => { controller.destroy(); video.remove(); subtitles.remove() })
  return { video, controller, events, reads: () => reads }
}

const seedDetachedTail = async (video: HTMLVideoElement, events: RecordedOutput[]) => {
  await expect.poll(() => bufferedRanges(video).length > 0, { timeout: 15_000 }).toBe(true)
  await seekToAndWait(video, 45)
  await expect.poll(() => {
    const r = bufferedRanges(video)
    return r.length === 1 && r[0]![0] >= 40 && r[0]![1] >= 59.5 && events.some((e) => e.type === 'end')
  }, { timeout: 15_000 }).toBe(true)
  return bufferedRanges(video)[0]!
}

it('reports run.bufferedEnd and buffered-end across seek-back merges when opted in, and re-offers after later eviction', async () => {
  const { video, events, reads } = await open({ bufferedEnd: true })
  const [tailFrom, tailTo] = await seedDetachedTail(video, events)

  events.length = 0
  await seekToAndWait(video, 0.5)
  await expect.poll(() => bufferedRanges(video).some(([start, end]) => start <= 0.5 && end >= 30), { timeout: 15_000 }).toBe(true)
  await seekToAndWait(video, 16)

  await expect.poll(() => events.some((e) => e.type === 'buffered-end'), { timeout: 20_000 }).toBe(true)
  const firstRun = events.find((e): e is Extract<RecordedOutput, { type: 'run' }> => e.type === 'run')
  expect(firstRun?.bufferedEnd).toBeDefined()
  expect(Math.abs(firstRun!.bufferedEnd!.from - tailFrom)).toBeLessThan(0.2)
  expect(Math.abs(firstRun!.bufferedEnd!.to - tailTo)).toBeLessThan(0.2)

  const beIdx = events.findIndex((e) => e.type === 'buffered-end')
  const bufferedEndEvent = events[beIdx] as Extract<RecordedOutput, { type: 'buffered-end' }>
  expect(bufferedEndEvent.from).toBe(firstRun!.bufferedEnd!.from)
  expect(bufferedEndEvent.to).toBe(firstRun!.bufferedEnd!.to)
  expect(events.some((e) => e.type === 'end')).toBe(false)
  expect(events.slice(beIdx + 1)).toEqual([])
  expect(bufferedRanges(video).length).toBe(1)
  expect(bufferedRanges(video)[0]![0]).toBeLessThanOrEqual(0.5)
  expect(bufferedRanges(video)[0]![1]).toBeGreaterThanOrEqual(59.5)

  const beforeReturnEvents = events.length
  const beforeReturnReads = reads()
  await seekToAndWait(video, 46)
  await new Promise((done) => setTimeout(done, 250))
  expect(events.slice(beforeReturnEvents)).toEqual([])
  expect(reads()).toBe(beforeReturnReads)

  // Moving to 46 s trims the front back to ~26 s while keeping EOF buffered; the next seek-back must offer the retained tail again.
  await expect.poll(() => {
    const r = bufferedRanges(video)
    return r.length === 1 && r[0]![0] >= 24 && r[0]![1] >= 59.5
  }, { timeout: 10_000 }).toBe(true)

  events.length = 0
  await seekToAndWait(video, 0.5)
  await expect.poll(() => bufferedRanges(video).some(([start, end]) => start <= 0.5 && end >= 26), { timeout: 15_000 }).toBe(true)
  await seekToAndWait(video, 16)
  await expect.poll(() => events.some((e) => e.type === 'buffered-end'), { timeout: 20_000 }).toBe(true)
  const secondRun = events.find((e): e is Extract<RecordedOutput, { type: 'run' }> => e.type === 'run')
  const secondEnd = events.find((e): e is Extract<RecordedOutput, { type: 'buffered-end' }> => e.type === 'buffered-end')
  expect(secondRun?.bufferedEnd).toEqual({ from: secondEnd!.from, to: secondEnd!.to })
  expect(events.some((e) => e.type === 'end')).toBe(false)
}, 60_000)

it('omits run.bufferedEnd and buffered-end when bufferedEnd opt-in is not enabled', async () => {
  const { video, events } = await open()
  await seedDetachedTail(video, events)

  events.length = 0
  await seekToAndWait(video, 0.5)
  await expect.poll(() => bufferedRanges(video).some(([start, end]) => start <= 0.5 && end >= 30), { timeout: 15_000 }).toBe(true)
  await seekToAndWait(video, 16)
  await expect.poll(() => {
    const r = bufferedRanges(video)
    return r.length === 1 && r[0]![0] <= 0.5 && r[0]![1] >= 59.5
  }, { timeout: 20_000 }).toBe(true)
  await new Promise((done) => setTimeout(done, 250))

  const runEvent = events.find((e): e is Extract<RecordedOutput, { type: 'run' }> => e.type === 'run')
  expect(runEvent?.bufferedEnd).toBeUndefined()
  expect(events.some((e) => e.type === 'buffered-end')).toBe(false)
}, 40_000)

it('starts a new run before any fragment if buffered tail is removed after buffered-end', async () => {
  let activeSb: SourceBuffer | undefined
  const { video, events } = await open({
    bufferedEnd: true,
    captureSourceBuffer: (sb) => { activeSb = sb },
  })
  await seedDetachedTail(video, events)

  events.length = 0
  await seekToAndWait(video, 0.5)
  await expect.poll(() => bufferedRanges(video).some(([start, end]) => start <= 0.5 && end >= 30), { timeout: 15_000 }).toBe(true)
  await seekToAndWait(video, 16)
  await expect.poll(() => events.some((e) => e.type === 'buffered-end'), { timeout: 20_000 }).toBe(true)

  const afterBufferedEnd = events.length
  const sb = activeSb!
  await new Promise<void>((resolve) => {
    const remove = () => {
      sb.addEventListener('updateend', () => resolve(), { once: true })
      sb.remove(50, 65)
    }
    if (sb.updating) sb.addEventListener('updateend', remove, { once: true })
    else remove()
  })

  // Jump within [0, 50) where alreadyPlayable skips seeking so pump() refills toward the removed EOF.
  await seekToAndWait(video, 35)
  await expect.poll(() => {
    const r = bufferedRanges(video)
    return r.some(([start, end]) => start <= 35 && end >= 59.5)
  }, { timeout: 20_000 }).toBe(true)

  const followUp = events.slice(afterBufferedEnd)
  const firstFragOrEnd = followUp.findIndex((e) => e.type === 'fragment' || e.type === 'end')
  const firstRun = followUp.findIndex((e) => e.type === 'run')
  expect(firstRun).toBeGreaterThanOrEqual(0)
  expect(firstFragOrEnd).toBeGreaterThan(firstRun)
}, 45_000)
