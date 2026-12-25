import { afterEach, expect, it, vi } from 'vite-plus/test'
import { server } from 'vite-plus/test/browser'

import { startPlayback } from '../../../src/lib/engine'
import { playerAssets } from '../../../src/asset-urls'
import { openFilm, type Packet } from './matroska.fixture'
import { slowDecoder } from './slow-decoder.fixture'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

const PICTURE = 1
const SOUND = 2
type Film = Awaited<ReturnType<typeof openFilm>>

/** Plays a 4 s film whose picture the player draws itself, without the packets of its sound that `missing` picks. */
const play = async (
  missing: (packet: Packet) => boolean, change?: (film: Film) => Promise<Film['bytes'] | void>, name = 'software-mpeg4.mkv',
  libavWorkerUrl = playerAssets.libavWorkerUrl,
) => {
  const film = await openFilm(name)
  film.packets.filter((packet) => packet.track === SOUND && missing(packet)).forEach(film.drop)
  const bytes = await change?.(film) ?? film.bytes
  const stage = document.createElement('div')
  const video = document.createElement('video')
  video.muted = true
  const subtitles = document.createElement('div')
  stage.append(video, subtitles)
  document.body.append(stage)
  cleanups.push(() => stage.remove())
  const controller = await startPlayback({
    ...playerAssets, libavWorkerUrl, publicPath: new URL(playerAssets.publicPath, location.href).href, videoDecode: 'software',
    videoElement: video, subtitleContainer: subtitles, length: bytes.byteLength,
    read: async (offset, size) => bytes.slice(offset, offset + size).buffer,
  })
  cleanups.push(controller.destroy)
  void video.play().catch(() => {})
  return { video, picture: () => Number(stage.querySelector<HTMLCanvasElement>('[data-software-video]')!.dataset.ptsMs) / 1000 }
}

it('shows a film to its end though its sound ends before', async () => {
  const { video, picture } = await play(({ time }) => time >= 2)
  await expect.poll(() => video.ended, { timeout: 10_000 }).toBe(true)
  expect(video.duration).toBeCloseTo(4, 1)
  await expect.poll(picture).toBeGreaterThan(3.9)
}, 15_000)

it('ends a film that was cut with its last picture, not where the file says that it ends', async () => {
  const { video, picture } = await play(() => false, async ({ bytes }) => bytes.slice(0, bytes.length * 0.4))
  await expect.poll(() => video.ended, { timeout: 10_000 }).toBe(true)
  expect(video.duration - picture()).toBeLessThan(2.1)
}, 15_000)

/** Leaves the first 49 pictures of a film, and the file still names 300 s. */
const cut = async ({ packets, drop, nameLength }: Film) => {
  // the last picture ends at 2.041 s, and 2.041 - 0.1 is less than what a browser makes of it
  packets.filter(({ track }) => track === PICTURE).slice(49).forEach(drop)
  nameLength(300)
}

it.each([['software-mpeg4.mkv', 0], ['software-silent.mkv', 0.5]])('ends %s with its last picture after a jump at %s s to where the file says that it goes on', async (name, at) => {
  const { video, picture } = await play(({ time }) => time >= 1, cut, name, slowDecoder(10))
  await expect.poll(() => video.currentTime, { timeout: 10_000 }).toBeGreaterThanOrEqual(at)
  video.currentTime = 240
  await expect.poll(() => video.ended, { timeout: 8_000 }).toBe(true)
  expect(video.duration).toBeCloseTo(2.041, 1)
  expect(picture()).toBe(2)
}, 20_000)

it('knows where a film without sound was cut after a jump close to that place', async () => {
  const { video } = await play(() => false, cut, 'software-silent.mkv')
  await expect.poll(() => video.currentTime, { timeout: 10_000 }).toBeGreaterThan(0.5)
  video.pause()
  video.currentTime = 1.9
  await expect.poll(() => video.duration, { timeout: 5_000 }).toBeCloseTo(2.041, 1)
}, 20_000)

it('ends a film without sound after a jump close to its end', async () => {
  const { video } = await play(() => false, undefined, 'software-hdr-pq.mkv')
  await expect.poll(() => video.buffered.length && video.buffered.end(0), { timeout: 10_000 }).toBeGreaterThan(3.9)
  video.currentTime = 2
  await expect.poll(() => video.ended, { timeout: 8_000 }).toBe(true)
}, 20_000)

it('plays a film without sound to its end in time on a computer much too slow for its picture', async () => {
  const { video } = await play(() => true, undefined, undefined, slowDecoder(500))
  await expect.poll(() => video.currentTime, { timeout: 10_000 }).toBeGreaterThan(0)
  await expect.poll(() => video.ended, { timeout: 8_000 }).toBe(true)
}, 20_000)

it('starts a film at once though its sound begins later', async () => {
  const { video, picture } = await play(({ time }) => time < 1.5)
  await expect.poll(() => video.currentTime, { timeout: 5000 }).toBeGreaterThan(0.5)
  expect(video.currentTime).toBeLessThan(1.5)
  await expect.poll(() => Math.abs(picture() - video.currentTime)).toBeLessThan(0.2)
  await expect.poll(() => video.ended, { timeout: 10_000 }).toBe(true)
}, 15_000)

// how much the player's own reader keeps, which is the same in every browser
it.skipIf(server.browser === 'firefox')('shows the picture in step where more of it follows the last sound than the reader may keep', async () => {
  const { video, picture } = await play(({ time }) => time >= 1, ({ bytes, packets, append }) => {
    const { data, size } = packets.findLast(({ track, key }) => track === PICTURE && key)!
    const large = new Uint8Array(33 << 20)
    large.set(bytes.subarray(data, data + size))
    return append(PICTURE, 4, large)
  })
  await expect.poll(() => video.currentTime, { timeout: 10_000 }).toBeGreaterThan(2.5)
  expect(Math.abs(picture() - video.currentTime)).toBeLessThan(0.2)
}, 15_000)

/** Makes a second of the picture 20 MB, and the reader may keep 32 MB of it. */
const heavy = ({ pad }: Film) => pad(PICTURE, 850_000)

it('puts no silence where the sound only comes later, since the pictures before it are more than the reader may keep', async () => {
  const change = vi.spyOn(SourceBuffer.prototype, 'changeType')
  cleanups.push(() => change.mockRestore())
  const { video } = await play(() => false, heavy)
  await expect.poll(() => video.currentTime, { timeout: 10_000 }).toBeGreaterThan(1.2)
  expect(change).not.toHaveBeenCalled()
}, 15_000)

it('plays on after a jump to right before what is loaded of a part without sound', async () => {
  const { video } = await play(({ time }) => time >= 1, heavy)
  video.currentTime = 2.5
  await expect.poll(() => video.currentTime, { timeout: 10_000 }).toBeGreaterThan(2.5)
  video.currentTime = 1.6
  await expect.poll(() => video.currentTime, { timeout: 5_000 }).toBeGreaterThan(2.6)
}, 20_000)

it('begins anew where the browser stands and wants more sound than such a film can give it', async () => {
  const { video } = await play(() => false, heavy)
  video.playbackRate = 0
  await expect.poll(() => video.buffered.length && video.buffered.end(0), { timeout: 10_000 }).toBeGreaterThan(1)
  const anew = vi.fn()
  video.addEventListener('seeking', anew)
  // as Chromium after it ran out of sound for the third time
  Object.defineProperty(video, 'readyState', { value: HTMLMediaElement.HAVE_CURRENT_DATA })
  await expect.poll(() => anew.mock.calls.length, { timeout: 3_000 }).toBeGreaterThan(0)
  expect(video.currentTime).toBeLessThan(0.5)
}, 15_000)
