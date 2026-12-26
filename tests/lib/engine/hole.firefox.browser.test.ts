import { afterEach, describe, expect, it } from 'vite-plus/test'
import { server } from 'vite-plus/test/browser'

import { startPlayback } from '../../../src/lib/engine'
import { playerAssets } from '../../../src/asset-urls'
import { openFilm } from './matroska.fixture'

// what the player does whatever the browser says is looked at once
const inChromium = it.skipIf(server.browser === 'firefox')

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

/** Plays a film, of which what lies behind `last` loads after `held`. */
const play = async (bytes: Uint8Array<ArrayBuffer>, videoDecode: 'passthrough' | 'software', last = Infinity, held?: Promise<void>) => {
  const stage = document.createElement('div')
  const video = document.createElement('video')
  video.muted = true
  const subtitles = document.createElement('div')
  stage.append(video, subtitles)
  document.body.append(stage)
  cleanups.push(() => stage.remove())
  const controller = await startPlayback({
    ...playerAssets, videoElement: video, subtitleContainer: subtitles, length: bytes.byteLength, videoDecode, bufferSize: 8_192,
    read: async (offset, size) => {
      if (offset < last && offset + size > last) await held
      return bytes.slice(offset, offset + size).buffer
    },
  })
  cleanups.push(controller.destroy)
  void video.play().catch(() => {})
  return video
}

/** Opens the 60 s film with nothing in it from `from` to 58 s, as two recordings joined into one file are. Its last second loads after `held`. */
const open = async (videoDecode: 'passthrough' | 'software', from = 2, held?: Promise<void>) => {
  const { bytes, packets, drop } = await openFilm('step-tone.mkv')
  packets.filter(({ time }) => time >= from && time < 58).forEach(drop)
  return play(bytes, videoDecode, packets.find(({ time }) => time > 59.5)!.element, held)
}

describe.each(['passthrough', 'software'] as const)('a film with a hole in it (%s)', (videoDecode) => {
  it.each([1, 8])('goes over the hole at %s times the speed to a film that is loaded to its end, and ends there', async (speed) => {
    const video = await open(videoDecode)
    video.playbackRate = speed
    // at each jump, how long the film is, and up to where it is loaded without a break
    const jumps: number[][] = []
    video.addEventListener('seeking', () => {
      const { buffered, currentTime, duration } = video
      const ends = Array.from({ length: buffered.length }, (_, i) => buffered.end(i))
      jumps.push([duration, ends.find((end) => end > currentTime)!])
    })
    await expect.poll(() => video.ended, { timeout: 15_000 }).toBe(true)
    expect(jumps).toEqual([[expect.closeTo(60, 0), expect.closeTo(60, 0)]])
    expect(video.currentTime).toBeCloseTo(60, 0)
  }, 20_000)

  const goesOnAfterJump = async (video: HTMLVideoElement) => {
    video.currentTime = 30
    await expect.poll(() => video.currentTime, { timeout: 15_000 }).toBeGreaterThan(58.5)
  }
  it('goes on there after a jump into it', async () => goesOnAfterJump(await open(videoDecode)), 20_000)
  inChromium('goes on there after a jump into it in a browser that does not say, as WebKit, that it waits', async () => {
    const video = await open(videoDecode)
    Object.defineProperty(video, 'readyState', { get: () => video.seeking ? 3 : Reflect.get(HTMLMediaElement.prototype, 'readyState', video) })
    await goesOnAfterJump(video)
  }, 20_000)
})

it('plays across the same gap again when the last two seconds are still loaded', async () => {
  const video = await open('passthrough')
  video.playbackRate = 4
  await expect.poll(() => video.currentTime, { timeout: 10_000 }).toBeGreaterThan(58.25)
  video.pause()
  await expect.poll(() => video.buffered.length && video.buffered.start(0)).toBeGreaterThan(57)
  video.currentTime = 1.85
  await expect.poll(() => video.seeking).toBe(false)
  expect(video.currentTime).toBeCloseTo(1.85, 1)
  await video.play()
  await expect.poll(() => video.ended, { timeout: 8_000 }).toBe(true)
  expect(video.currentTime).toBeCloseTo(60, 0)
}, 30_000)

// Chromium plays over a gap here, and Safari stands before it
inChromium('fills the hole of a film drawn here from where its sound ends, when the browser took half a second more of it out, as Safari 18.4', async () => {
  const { appendBuffer, remove } = SourceBuffer.prototype
  cleanups.push(() => { Object.assign(SourceBuffer.prototype, { appendBuffer, remove }) })
  SourceBuffer.prototype.remove = function (start, end) { remove.call(this, Math.max(0, start - 0.47), end) }
  const gaps: number[] = []
  SourceBuffer.prototype.appendBuffer = function (data) {
    const piece = data as ArrayBuffer
    const start = new TextDecoder('latin1').decode(piece).indexOf('tfdt') + 8
    // two seconds of silence are 1 KB
    if (start > 8 && piece.byteLength < 2_000) {
      gaps.push(Number(new DataView(piece).getBigUint64(start)) / 48_000 + this.timestampOffset - this.buffered.end(0))
    }
    appendBuffer.call(this, piece)
  }
  await open('software')
  await expect.poll(() => gaps[0], { timeout: 5_000 }).toBeCloseTo(0, 1)
}, 20_000)

inChromium('stays where the viewer jumped to while the film behind a hole was still loading', async () => {
  let release = () => {}
  const video = await open('passthrough', 6, new Promise((resolve) => { release = resolve }))
  video.playbackRate = 4
  // what lies behind the hole is loaded only for a playhead that is about to go there
  await expect.poll(() => video.buffered.length && video.buffered.end(video.buffered.length - 1), { timeout: 15_000 }).toBeGreaterThan(58.01)
  video.playbackRate = 1
  video.currentTime = 1
  release()
  await expect.poll(() => Math.floor(video.currentTime), { timeout: 5_000 }).toBe(3)
}, 30_000)

it('does not take a jump back for a hole before the browser has told of it', async () => {
  const { setInterval } = window
  let look = () => {}
  window.setInterval = ((run: () => void, ms: number) => setInterval(look = run, ms)) as typeof window.setInterval
  cleanups.push(() => { window.setInterval = setInterval })
  const video = await play((await openFilm('step-tone.mkv')).bytes, 'software')
  video.currentTime = 30
  await expect.poll(() => video.currentTime, { timeout: 10_000 }).toBeGreaterThan(30.2)
  const { appendBuffer } = SourceBuffer.prototype
  const landed = await new Promise<number>((resolve) => {
    cleanups.push(() => { SourceBuffer.prototype.appendBuffer = appendBuffer })
    SourceBuffer.prototype.appendBuffer = function (data) {
      SourceBuffer.prototype.appendBuffer = appendBuffer
      appendBuffer.call(this, data)
      video.currentTime = 1
      look()
      resolve(video.currentTime)
    }
  })
  expect(landed).toBe(1)
}, 20_000)

// A film that FFmpeg wrote behind a slow encoder, as many of AV1, can hold its sound seconds before its picture. What is read
// from a keyframe on then lacks the sound of the next seconds.
it('goes on after a jump in a film that holds its sound 8 s before its picture', async () => {
  const { bytes, packets } = await openFilm('normalizer-flac.mkv')
  const view = new DataView(bytes.buffer)
  for (const { track, data, time } of packets) if (track === 2 && time > 30) view.setInt16(data - 3, view.getInt16(data - 3) + 8_000)
  const video = await play(bytes, 'passthrough')
  await expect.poll(() => video.currentTime).toBeGreaterThan(0.2)
  video.currentTime = 45
  await expect.poll(() => video.currentTime, { timeout: 10_000 }).toBeGreaterThan(45.5)
}, 20_000)

// as in the recording of a screen on which nothing happens
it('goes on in a film without sound whose picture stays the same for longer than the player loads ahead', async () => {
  const { bytes, tracks, packets, drop } = await openFilm('normalizer-opus.webm')
  drop(tracks[1]!)
  packets.filter(({ track, time }) => track === 2 || (time >= 2 && time < 58)).forEach(drop)
  const video = await play(bytes, 'passthrough')
  await expect.poll(() => video.currentTime, { timeout: 10_000 }).toBeGreaterThan(3)
}, 20_000)
