import { afterEach, expect, it, vi } from 'vite-plus/test'
import { server } from 'vite-plus/test/browser'

import { startPlayback } from '../../../src/lib/engine'
import { playerAssets } from '../../../src/asset-urls'

/**
 * A seek into the last seconds of a file whose end is buffered plays on to `ended`, and positions nothing.
 *
 * No target there can have the full runway a seek otherwise needs, so the runway stops at the end of
 * the file. Asking for the full 3 s re-positioned the remuxer, and once it appended over the buffered
 * end Firefox 151 stayed at the end for good and never fired `ended`: 0 of 16 runs at 2 s before the
 * end, against 8 of 8 with no remuxer seek (measured 2026-10-11). Chromium ends either way and is the
 * control.
 *
 * The two uneven files are why that end is the furthest append and not the declared duration, which is
 * the longer track: while the MediaSource is open, `buffered` ends at the shorter one, 0.4 s earlier,
 * and evict() reopens it on every trim. `remove(0, 0.5)` reopens it the same way. Capped at the declared
 * duration, Firefox ended 1 of 12 such seeks, each after a remuxer seek (measured 2026-10-11).
 *
 * The file whose audio ends 1 s early is the one where the playhead passes the shorter track's end while
 * the MediaSource is open, so no range holds it: until the end was re-armed from the playhead's position
 * too, it never ended in either engine, 0 of 3 runs each (measured 2026-10-11).
 *
 * The same seek while the reader, sent back to the front, is still re-reading toward the end: the runway
 * rule re-positioned the remuxer there because the reader had not reached the end since, and Firefox 151
 * waited at the end for good, 3 runs of 3 on each file, the audio-short one at 29.707 (measured 2026-10-12).
 * That end counts only while it is still buffered: counted from a flag alone, a move to the end of a file
 * whose end had been removed went back to 20.005 of 30.08 in both engines, 2 runs of 2 (measured 2026-10-12).
 *
 * Past that seek back the reader read on from the front through what was buffered: 13 reads of 32 KB in
 * Chromium and 14 in Firefox after the move, where 0.10.14, which positioned the remuxer there, made 4, 3 runs
 * of 3 (measured 2026-10-12). Over a torrent each one fetches pieces nobody needs. At the default read size one
 * read holds the whole fixture, so only small reads can count them.
 *
 * A move just past what was read leaves a hole up to the keyframe the remuxer seeks to. With keyframes 0.833 s
 * apart it is under the 1 s slack, so the range after it counted as the one holding a playhead stopped in it: after
 * a seek back with every read 2.5 s late nothing read the hole, and playback stayed at 9.075 in Chromium and 9.165
 * in Firefox for good, 5 runs of 5 (measured 2026-10-12).
 *
 * The end is re-armed every 100 ms behind whatever the SourceBuffer has queued, so it could run after a move had
 * started a remuxer seek and before that seek appended the end again. Firefox 151 then sometimes waited at the end
 * for good, 4 of 1060 end moves (measured 2026-10-12). Holding back a trim's `updateend` forces that order in both
 * engines.
 */
const FIXTURES = ['/loud-tone.mkv', '/short-audio-tone.mkv', '/short-video-tone.mkv']

// what is the player's own doing, as what it reads and when, is looked at once
const inChromium = it.skipIf(server.browser === 'firefox')

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  vi.restoreAllMocks()
})

const seek = (video: HTMLVideoElement, time: number) =>
  new Promise<void>((resolve) => {
    video.addEventListener('seeked', () => resolve(), { once: true })
    video.currentTime = time
  })

const open = async (fixture: string, bufferSize?: number) => {
  const size = Number((await fetch(fixture, { method: 'HEAD' })).headers.get('content-length'))
  expect(size, 'run `node scripts/fixture.mjs` to generate the test media').toBeGreaterThan(0)
  const video = document.createElement('video')
  video.muted = true
  const subtitles = document.createElement('div')
  document.body.append(video, subtitles)
  const addSourceBuffer = vi.spyOn(MediaSource.prototype, 'addSourceBuffer')
  const reads: number[] = []
  // reads from `holdFrom` on wait until released, as a torrent holds pieces it lacks, and answer `delay` ms late
  const source = { holdFrom: Infinity, delay: 0 }
  const held: (() => void)[] = []
  const release = () => {
    source.holdFrom = Infinity
    held.splice(0).forEach((done) => done())
  }
  const controller = await startPlayback({
    videoElement: video,
    subtitleContainer: subtitles,
    length: size,
    bufferSize,
    read: async (offset, length) => {
      reads.push(offset)
      if (offset >= source.holdFrom) await new Promise<void>((done) => held.push(done))
      if (source.delay) await new Promise((done) => setTimeout(done, source.delay))
      const end = Math.min(offset + length, size) - 1
      if (end < offset) return new ArrayBuffer(0)
      return (await fetch(fixture, { headers: { range: `bytes=${offset}-${end}` } })).arrayBuffer()
    },
    ...playerAssets,
  })
  cleanups.push(() => { controller.destroy(); release(); video.remove(); subtitles.remove() })
  const mediaSource = addSourceBuffer.mock.contexts[0] as MediaSource
  const sourceBuffer = addSourceBuffer.mock.results[0].value as SourceBuffer
  return { video, controller, reads, mediaSource, sourceBuffer, source, held, release }
}

// the whole file read, or what there is `from` a time on, and its end signalled, then the MediaSource reopened
const buffered = async (fixture: string, { bufferSize, from }: { bufferSize?: number, from?: number } = {}) => {
  const opened = await open(fixture, bufferSize)
  const { video, mediaSource, sourceBuffer } = opened
  if (from) await seek(video, from)
  await expect.poll(() => mediaSource.readyState, { timeout: 30_000 }).toBe('ended')
  const reopen = async (start = 0, end = 0.5) => {
    // the player may still be taking away what was played
    await expect.poll(() => sourceBuffer.updating).toBe(false)
    sourceBuffer.remove(start, end)
    // at once, since the player may have signalled the end again by the time the removal is done
    expect(mediaSource.readyState).toBe('open')
    await new Promise((done) => sourceBuffer.addEventListener('updateend', done, { once: true }))
  }
  return { ...opened, reopen }
}

it.each(FIXTURES)('plays %s to the end from a seek 2 s before its buffered end', async (fixture) => {
  const { video, reopen } = await buffered(fixture, { from: 20 })
  await video.play()
  await expect.poll(() => video.currentTime).toBeGreaterThan(20.1)
  await reopen()
  video.playbackRate = 4
  video.currentTime = video.duration - 2
  await expect.poll(() => video.ended, { timeout: 8_000 }).toBe(true)
  // where the longer track ends
  expect(video.currentTime).toBeGreaterThan(29.9)
})

it('plays a film whose sound ends 1 s early to the end from within that second, though its MediaSource was reopened there', async () => {
  const { video, reopen } = await buffered('/shorter-audio-tone.mkv', { from: 20 })
  await seek(video, video.duration - 0.6)
  await reopen(20, 21)
  await video.play()
  await expect.poll(() => video.ended, { timeout: 8_000 }).toBe(true)
  expect(video.currentTime).toBeGreaterThan(29.9)
})

it.each(['/loud-tone.mkv', '/short-audio-tone.mkv'])('plays %s to the end from a seek 2 s before its buffered end while the front is re-read', async (fixture) => {
  const { video } = await buffered(fixture)
  await seek(video, 21)
  await video.play()
  // the front evicted, so the seek back re-positions the remuxer there
  await expect.poll(() => video.buffered.start(0), { timeout: 6_000 }).toBeGreaterThan(0.5)
  await seek(video, 0.2)
  // a jump right after another is taken for a drag, and waits
  await new Promise((done) => setTimeout(done, 300))
  video.currentTime = video.duration - 2
  await expect.poll(() => video.ended, { timeout: 12_000 }).toBe(true)
}, 30_000)

// A film whose picture the player draws is read again after every jump. With the last of its sound appended again, one jump
// in ten or so never ended (Firefox 153, 2026-12-24).
it('ends a film that it decodes itself after a jump into its last moments, and keeps the sound that is loaded', async () => {
  const { video, sourceBuffer } = await buffered('/software-mpeg4.mkv')
  const appendBuffer = vi.spyOn(sourceBuffer, 'appendBuffer')
  for (const before of [0.3, 1.5, 0.2]) {
    video.currentTime = video.duration - before
    void video.play()
    await expect.poll(() => video.ended, { timeout: 8_000 }).toBe(true)
  }
  expect(appendBuffer).not.toHaveBeenCalled()
})

inChromium.each(['/loud-tone.mkv', '/short-audio-tone.mkv'])('reads no more on a move near the end of %s after a seek back than a remuxer seek there', async (fixture) => {
  const { video, reads } = await buffered(fixture, { bufferSize: 32_768 })
  await seek(video, 21)
  await video.play()
  await expect.poll(() => video.buffered.start(0), { timeout: 6_000 }).toBeGreaterThan(0.5)
  await seek(video, 0.2)
  const before = reads.length
  video.playbackRate = 4
  video.currentTime = video.duration - 2
  await expect.poll(() => video.ended, { timeout: 12_000 }).toBe(true)
  await new Promise((done) => setTimeout(done, 1_000))
  expect(reads.length - before).toBeLessThanOrEqual(4)
}, 30_000)

inChromium('plays on through a hole under 1 s before the buffered end while a seek back re-reads slowly', async () => {
  const { video, controller, mediaSource, source, held } = await open('/short-gop-tone.mkv', 32_768)
  const hold = controller.indexes.find(({ timestamp }) => timestamp >= 8)!.pos
  source.holdFrom = hold
  await expect.poll(() => held.length, { timeout: 20_000 }).toBeGreaterThan(0)
  await new Promise((done) => setTimeout(done, 300))
  source.holdFrom = Infinity
  // past what was read, so the remuxer seeks to the next keyframe and leaves a hole up to it
  video.currentTime = video.buffered.end(video.buffered.length - 1) + 1
  await expect.poll(() => mediaSource.readyState, { timeout: 15_000 }).toBe('ended')
  await new Promise((done) => setTimeout(done, 500))
  expect(video.buffered.length).toBe(2)
  const hole = video.buffered.start(1)
  expect(hole - video.buffered.end(0)).toBeLessThan(1)
  source.delay = 1_500
  video.currentTime = hole - 2.5
  await video.play()
  // the control: it stands still at the hole before that is read
  await expect.poll(() => video.currentTime > hole - 1.2 && video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA, { interval: 10 }).toBe(true)
  expect(video.buffered.length).toBe(2)
  await expect.poll(() => video.currentTime, { timeout: 25_000 }).toBeGreaterThan(hole + 1)
}, 50_000)

inChromium.each(['/loud-tone.mkv', '/short-audio-tone.mkv'])('stays at the end of %s on a move there while its removed end is read again', async (fixture) => {
  const { video, reopen, source, release } = await buffered(fixture)
  const duration = video.duration
  await reopen(20, duration)
  await video.play()
  source.holdFrom = 0
  video.currentTime = duration
  await new Promise((done) => setTimeout(done, 500))
  release()
  await expect.poll(() => video.ended, { timeout: 8_000 }).toBe(true)
  expect(video.currentTime).toBeGreaterThan(duration - 1)
})

inChromium('signals no end queued before a move until the move\'s remuxer seek has appended', async () => {
  const { video, mediaSource, sourceBuffer } = await buffered('/short-video-tone.mkv')
  await seek(video, 20)
  await video.play()
  // the next trim evict() makes reopens the MediaSource and, held here, keeps everything queued after it waiting
  let finishTrim: (() => void) | undefined
  const listen = sourceBuffer.addEventListener.bind(sourceBuffer)
  vi.spyOn(sourceBuffer, 'addEventListener').mockImplementation((type, listener, options) => {
    if (type !== 'updateend' || finishTrim) return listen(type, listener, options)
    finishTrim = () => (listener as EventListener)(new Event('updateend'))
  })
  await expect.poll(() => finishTrim, { timeout: 3_000 }).toBeDefined()
  expect(mediaSource.readyState).toBe('open')
  await new Promise((done) => setTimeout(done, 300))
  const endOfStream = vi.spyOn(mediaSource, 'endOfStream')
  const appendBuffer = vi.spyOn(sourceBuffer, 'appendBuffer')
  // past the video's end, which the open MediaSource does not hold, so the move re-positions the remuxer
  video.currentTime = video.duration - 0.3
  await new Promise((done) => video.addEventListener('seeking', done, { once: true }))
  await new Promise((done) => setTimeout(done, 300))
  finishTrim!()
  await expect.poll(() => appendBuffer.mock.calls.length, { timeout: 5_000 }).toBeGreaterThan(0)
  const appended = appendBuffer.mock.invocationCallOrder[0]
  expect(endOfStream.mock.invocationCallOrder.filter((call) => call < appended)).toEqual([])
  await expect.poll(() => video.ended, { timeout: 8_000 }).toBe(true)
})

inChromium.each(FIXTURES)('reads nothing for a prepared seek 2 s before the buffered end of %s', async (fixture) => {
  const { video, controller, reads, reopen } = await buffered(fixture, { from: 20 })
  await reopen()
  const before = reads.length
  await controller.prepareSeek(video.duration - 2)
  expect(reads.length).toBe(before)
})
