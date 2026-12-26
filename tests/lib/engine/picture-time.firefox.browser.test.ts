import { afterEach, expect, it } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'

import { startPlayback } from '../../../src/lib/engine'
import { playerAssets } from '../../../src/asset-urls'
import { painted } from './frame-number.fixture'

/**
 * The picture and the sound play at the time the subtitles, the seek bar and the keyframe index give them.
 *
 * A B-frame stream's first decode time sits 2 frames before its first picture, and libav-wasm before 0.9.0 shifted
 * every track by that much, at load and after each remuxer seek: each picture and each sound came 2 frames (83 ms at
 * 23.976 fps) late, frame k - 2 on screen at the time of frame k in Chrome 155 and Firefox 157, and Firefox's buffered
 * range started 82 ms after each keyframe (0.8.11, measured 2026-10-23; here on 0.8.13, frame 28 for 30 and a beep
 * 82 ms late in Chrome, the first frame unbuffered in Firefox). The fixture paints each frame's own number and beeps
 * from every k + 0.5 s.
 */
const FIXTURE = '/picture-time.mkv'
const FPS = 24000 / 1001
const firefox = navigator.userAgent.includes('Firefox')

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

const covers = (video: HTMLVideoElement, time: number) =>
  [...Array(video.buffered.length)].some((_, i) => video.buffered.start(i) <= time && time < video.buffered.end(i))

/** `before` hears how far into the film each read begins, and the read waits for what it returns. */
const open = async (film = FIXTURE, before?: (share: number) => void | Promise<void>) => {
  const size = Number((await fetch(film, { method: 'HEAD' })).headers.get('content-length'))
  expect(size, 'run `node scripts/fixture.mjs` to generate the test media').toBeGreaterThan(0)
  const video = document.createElement('video')
  const subtitles = document.createElement('div')
  document.body.append(video, subtitles)
  const controller = await startPlayback({
    videoElement: video,
    subtitleContainer: subtitles,
    length: size,
    bufferSize: before && 1 << 10,
    read: async (offset, length) => {
      await before?.(offset / size)
      const end = Math.min(offset + length, size) - 1
      if (end < offset) return new ArrayBuffer(0)
      return (await fetch(film, { headers: { range: `bytes=${offset}-${end}` } })).arrayBuffer()
    },
    ...playerAssets,
  })
  cleanups.push(() => { controller.destroy(); video.remove(); subtitles.remove() })
  return video
}

const frameAt = async (video: HTMLVideoElement, frame: number) => {
  video.currentTime = (frame + 0.5) / FPS
  // the player can jump there once more right after, for a piece that goes over the place
  for (let since = performance.now(); performance.now() - since < 150;) {
    await sleep(10)
    if (video.seeking || video.readyState < 2) since = performance.now()
  }
  return painted(video, frame)
}

it('shows the frame of the time it is at, from load and from a remuxer seek', async () => {
  const video = await open()
  await expect.poll(() => covers(video, 24), { timeout: 30_000 }).toBe(true)
  expect(covers(video, 0), 'the first frame is buffered at its own time').toBe(true)
  for (const frame of [30, 230, 500]) expect(await frameAt(video, frame)).toBe(frame)
  // not buffered, so the remuxer starts again at the keyframe at 40.04 s, with fragments cut every second
  video.currentTime = 45.5
  await expect.poll(() => covers(video, 50), { timeout: 30_000 }).toBe(true)
  expect(covers(video, 40.05), 'the keyframe is buffered at its own time').toBe(true)
  for (const frame of [1092, 1150, 1190]) expect(await frameAt(video, frame)).toBe(frame)
}, 120_000)

/**
 * The film is loaded up to a keyframe and the viewer jumps into the group after it, so the picture goes on right where the
 * last run ended and the sound does not. Chrome then kept the first picture of that group and dropped the rest, with no
 * gap in `buffered`: a paused film showed a picture from the next group (measured in 151, 2026-12-22).
 */
it('shows each frame of the group a seek lands in, right after what was loaded', async () => {
  const { appendBuffer } = SourceBuffer.prototype
  let full = true
  SourceBuffer.prototype.appendBuffer = function (data) {
    if (full && this.buffered.length && this.buffered.end(this.buffered.length - 1) > 19.9) throw new DOMException('The SourceBuffer is full', 'QuotaExceededError')
    return appendBuffer.call(this, data)
  }
  cleanups.push(() => { SourceBuffer.prototype.appendBuffer = appendBuffer })
  const video = await open()
  await expect.poll(() => covers(video, 19.9), { timeout: 30_000 }).toBe(true)
  await sleep(500)
  expect(covers(video, 20.1), 'nothing past the keyframe at 20.02 s may be loaded or this proves nothing').toBe(false)
  full = false
  video.currentTime = 21.8
  await expect.poll(() => covers(video, 31), { timeout: 30_000 }).toBe(true)
  for (const frame of [500, 600, 700]) expect(await frameAt(video, frame)).toBe(frame)
}, 60_000)

// a jump ahead leaves the reader there, so on the way back it reads the group again that the viewer is looking at
it('keeps the picture of a place that was loaded before while its group is read again', async () => {
  const video = await open()
  await expect.poll(() => covers(video, 4), { timeout: 30_000 }).toBe(true)
  await frameAt(video, 300)
  expect(covers(video, 9.9), 'the place has to lie before a gap or this proves nothing').toBe(false)
  expect(await frameAt(video, 79)).toBe(79)
  await expect.poll(() => covers(video, 9.9), { timeout: 30_000 }).toBe(true)
  await sleep(150)
  expect(painted(video, 79)).toBe(79)
}, 60_000)

it('keeps the picture up with the clock when it plays on in such a place', async () => {
  const video = await open()
  await expect.poll(() => covers(video, 4), { timeout: 30_000 }).toBe(true)
  await frameAt(video, 300)
  expect(covers(video, 9.9), 'the place has to lie before a gap or this proves nothing').toBe(false)
  video.muted = true
  await video.play()
  video.currentTime = 79.5 / FPS
  await expect.poll(() => video.currentTime, { timeout: 30_000 }).toBeLessThan(5)
  await expect.poll(() => video.currentTime, { timeout: 30_000 }).toBeGreaterThan(5.5)
  const frame = Math.floor(video.currentTime * FPS)
  expect(Math.abs(painted(video, frame) - frame)).toBeLessThan(4)
}, 60_000)

// a visit to a place from before what is loaded leaves the reader there, and later it comes by the viewer on its way on
it('keeps the picture while the reader comes by from an earlier place', async () => {
  const video = await open()
  await expect.poll(() => covers(video, 26), { timeout: 30_000 }).toBe(true)
  await frameAt(video, 600)
  await expect.poll(() => !covers(video, 2) && covers(video, 55), { timeout: 30_000 }).toBe(true)
  await frameAt(video, 48)
  expect(await frameAt(video, 636)).toBe(636)
  await expect.poll(() => covers(video, 56.5), { timeout: 30_000 }).toBe(true)
  await sleep(150)
  expect(painted(video, 636)).toBe(636)
}, 60_000)

// what is read for a jump to right behind loaded film begins at a keyframe in there, with a little sound from before it
it('keeps the last pictures before a keyframe that the reader begins at', async () => {
  const video = await open()
  await expect.poll(() => covers(video, 4), { timeout: 30_000 }).toBe(true)
  await frameAt(video, 330)
  await expect.poll(() => covers(video, 41), { timeout: 30_000 }).toBe(true)
  expect(covers(video, 47), 'the place has to lie behind what is loaded or this proves nothing').toBe(false)
  await frameAt(video, 1150)
  await expect.poll(() => covers(video, 52), { timeout: 30_000 }).toBe(true)
  for (const frame of [957, 958, 959, 960]) expect(await frameAt(video, frame)).toBe(frame)
}, 60_000)

it('does not stop the film while the reader comes by', async () => {
  const video = await open()
  await expect.poll(() => covers(video, 26), { timeout: 30_000 }).toBe(true)
  await frameAt(video, 600)
  await expect.poll(() => !covers(video, 2) && covers(video, 54), { timeout: 30_000 }).toBe(true)
  await frameAt(video, 48)
  await frameAt(video, 583)
  video.muted = true
  await video.play()
  const stops: string[] = []
  for (const type of ['seeking', 'waiting']) video.addEventListener(type, () => stops.push(type))
  await expect.poll(() => covers(video, 57), { timeout: 30_000 }).toBe(true)
  expect(stops).toEqual([])
  video.pause()
  // in what the browser had, up to the end of that, and in the group that it had only a part of
  for (const frame of [800, 957, 958, 959, 1197, 1198, 1199, 1230, 1360]) expect(await frameAt(video, frame)).toBe(frame)
}, 60_000)

// a jump to right before what is loaded has the reader go over that once more, a few seconds at a time
it('shows the picture of a loaded place while the reader is in the middle of its group', async () => {
  // its index is at the end
  let loads = 60
  let held = 0
  const video = await open(FIXTURE, (share) => {
    if (share * 60 < loads) return
    held++
    return new Promise(() => {})
  })
  loads = 55
  video.currentTime = 45
  await expect.poll(() => covers(video, 53), { timeout: 30_000 }).toBe(true)
  loads = 44
  held = 0
  video.currentTime = 39
  await expect.poll(() => held, { timeout: 30_000 }).toBeGreaterThan(0)
  await sleep(300)
  expect(await frameAt(video, 1127)).toBe(1127)
}, 60_000)

it('stands on the first picture of a trimmed film that is to be seen, at the start and back there', async () => {
  const video = await open('/trimmed.mp4')
  await expect.poll(() => video.readyState, { timeout: 30_000 }).toBeGreaterThanOrEqual(2)
  await expect.poll(() => painted(video, 288)).toBe(288)
  // the number is read by its low 8 bits
  expect(await frameAt(video, 100)).toBe(388 - 256)
  video.currentTime = 0
  await expect.poll(() => painted(video, 288)).toBe(288)
  await sleep(500)
  expect(painted(video, 288)).toBe(288)
  expect(video.currentTime).toBeLessThan(0.01)
}, 60_000)

// As some cameras begin a film. The place for the start is in that picture then, and Chrome rounded it down to one before it
it('plays a film whose first keyframe is shown after a picture that needs it', async () => {
  const video = await open('/late-keyframe.mp4')
  video.muted = true
  void video.play()
  await expect.poll(() => video.currentTime, { timeout: 8_000 }).toBeGreaterThan(0.5)
})

// the first sample over 0.2 after 0.3 s of quiet
const ONSET = `registerProcessor('onset', class extends AudioWorkletProcessor {
  last = -1e9
  process([input]) {
    const channel = input?.[0]
    for (let i = 0; channel && i < channel.length; i++) {
      if (Math.abs(channel[i]) <= 0.2) continue
      if (currentFrame + i - this.last > 0.3 * sampleRate) this.port.postMessage(0)
      this.last = currentFrame + i
    }
    return true
  }
})`

// Firefox runs no AudioContext headless
it.skipIf(firefox)('plays each beep at its own time', async () => {
  const video = await open()
  await expect.poll(() => covers(video, 6), { timeout: 30_000 }).toBe(true)
  // the user activation an unmuted play and a running AudioContext need
  await userEvent.click(document.body)
  const context = new AudioContext()
  cleanups.push(() => void context.close())
  await context.audioWorklet.addModule(URL.createObjectURL(new Blob([ONSET], { type: 'text/javascript' })))
  const onset = new AudioWorkletNode(context, 'onset')
  context.createMediaElementSource(video).connect(onset)
  onset.connect(new GainNode(context, { gain: 0 })).connect(context.destination)
  const late: number[] = []
  onset.port.onmessage = () => late.push(video.currentTime - (Math.round(video.currentTime - 0.5) + 0.5))
  await context.resume()
  video.currentTime = 0.2
  await video.play()
  await expect.poll(() => late.length, { timeout: 8_000 }).toBeGreaterThanOrEqual(3)
  video.pause()
  // the same file played natively: 0 to 7 ms; remuxed by libav-wasm 0.8.11, 85 to 89 ms (2026-10-23)
  for (const lag of late) expect(Math.abs(lag)).toBeLessThan(0.03)
}, 60_000)
