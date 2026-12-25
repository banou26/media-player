import { afterEach, expect, it, vi } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'

import { decodeSong } from '../../src/app/decoded-song'
import { playNative } from '../../src/app/native-source'

const closers: (() => void)[] = []
const close = () => { while (closers.length) closers.pop()!() }
afterEach(() => {
  close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const song = async (name: string) => new File([await (await fetch('/' + name)).blob()], name)
const element = async <T extends 'audio' | 'video'>(name: T) => {
  // or it may not start by itself
  await userEvent.click(document.body)
  const media = document.createElement(name)
  media.muted = true
  return media
}
const open = async (input: File, name: 'audio' | 'video' = 'audio') => {
  const media = await element(name)
  closers.push(decodeSong(media, input))
  void media.play().catch(() => {})
  return media
}
const openNative = async (input: File, name: 'audio' | 'video' = 'audio') => {
  const media = await element(name)
  closers.push(playNative(media, input, { play: true, report: () => {} }))
  return media
}
const reaches = (media: HTMLMediaElement, seconds: number) => expect.poll(() => media.currentTime).toBeGreaterThan(seconds)
const loaded = (media: HTMLMediaElement) => media.buffered.length && media.buffered.end(0)
/** Has every read of a file go through `read`, which gets the one it stands for and its place. */
const readBy = (file: File, read: (next: () => Promise<ArrayBuffer>, from: number) => Promise<ArrayBuffer>) =>
  Object.assign(file, { slice: (from: number, to: number) => ({ arrayBuffer: () => read(() => Blob.prototype.slice.call(file, from, to).arrayBuffer(), from) }) })
const gone = () => Promise.reject(new DOMException('Gone', 'NotReadableError'))
const never = () => new Promise<ArrayBuffer>(() => {})

it('loads about a minute ahead, also while it is paused, and then answers a jump at once', async () => {
  let away = false
  const audio = await element('audio')
  // No rest ends by itself. Each listens for the browser to be online again, which would end it early.
  vi.spyOn(window, 'setTimeout').mockReturnValue(0 as never)
  const listen = vi.spyOn(window, 'addEventListener')
  const rests = () => listen.mock.calls.filter(([type]) => type === 'online').length
  closers.push(decodeSong(audio, readBy(await song('song.wma'), next => away ? gone() : next())))
  // or an iPhone does not open it
  expect(audio.disableRemotePlayback).toBe(true)
  await expect.poll(rests, { timeout: 40_000 }).toBe(1)
  expect(loaded(audio)).toBeGreaterThan(60)
  expect(loaded(audio)).toBeLessThan(75)

  away = true
  audio.currentTime = 80
  await expect.poll(rests).toBe(2)
  // nor after a read that failed
  away = false
  audio.currentTime = 85
  await expect.poll(() => audio.seeking).toBe(false)
  close()
  expect(audio.disableRemotePlayback).toBe(false)
})

it('finds out how long a song is that does not say so, before it has loaded all of it', async () => {
  const audio = await open(readBy(await song('song.thd'), (next, from) => from ? never() : next()))
  await expect.poll(() => Math.abs(audio.duration - 5)).toBeLessThan(1)
})

it('ends behind the last sound where a person jumps past it, and goes on from an earlier place', async () => {
  const whole = await song('song.wma')
  const audio = await open(new File([whole.slice(0, whole.size / 2)], 'Cut.wma'))
  await reaches(audio, 0)
  audio.currentTime = audio.duration
  await expect.poll(() => audio.ended && audio.duration).toBeCloseTo(45, 0)
  // it did not read its way there
  expect(audio.buffered.length).toBe(2)
  const before = loaded(audio)
  audio.currentTime = before - 1
  void audio.play()
  await reaches(audio, before + 1)
})

it('goes on from the end of what is loaded, also where two parts of it have met', async () => {
  const audio = await open(new File(Array(40).fill(await song('song.thd')), 'Long.thd'))
  await expect.poll(() => loaded(audio), { timeout: 40_000 }).toBeGreaterThan(60)
  audio.currentTime = 100
  await expect.poll(() => audio.buffered.length > 1 && audio.buffered.end(1), { timeout: 40_000 }).toBeGreaterThan(160)
  audio.currentTime = 50
  await expect.poll(() => audio.buffered.length, { timeout: 40_000 }).toBe(1)

  const ends: number[] = []
  const { appendBuffer } = SourceBuffer.prototype
  vi.spyOn(SourceBuffer.prototype, 'appendBuffer').mockImplementation(function (this: SourceBuffer, piece) {
    ends.push(loaded(audio))
    appendBuffer.call(this, piece)
  })
  audio.currentTime = 150
  await expect.poll(() => ends.length).toBeGreaterThan(1)
  expect(ends[1]).toBeGreaterThan(ends[0]!)
}, 120_000)

it('reads again what it could not read, and says nothing of it', async () => {
  const append = vi.spyOn(SourceBuffer.prototype, 'appendBuffer')
  let fails = false
  const audio = await open(readBy(await song('song.caf'), (next, from) => {
    if (!fails || from < 500_000) return next()
    fails = false
    return gone()
  }))
  await expect.poll(() => loaded(audio)).toBeGreaterThan(0)
  fails = true
  await expect.poll(() => loaded(audio), { timeout: 40_000 }).toBeGreaterThan(29.9)
  // or ALAC in CAF is silent from there on, which takes hardly any bytes
  expect(append.mock.calls.reduce((sum, [piece]) => sum + piece.byteLength, 0)).toBeGreaterThan(30 * 15_000)
})

it('plays on after jumps whose first read fails', async () => {
  let fails = false
  const audio = await open(readBy(await song('song.wma'), next => {
    if (!fails) return next()
    fails = false
    return gone()
  }))
  await reaches(audio, 0)
  for (const place of [80, 45]) {
    fails = true
    audio.currentTime = place
    await reaches(audio, place + 0.2)
    expect(fails).toBe(false)
  }
})

it('plays what is loaded where it can read no more, and then fails', async () => {
  let failed = 0
  const audio = await open(readBy(await song('song.caf'), (next, from) => {
    if (from < 500_000 || from > 2_000_000) return next()
    failed++
    return gone()
  }))
  await expect.poll(() => failed).toBeGreaterThan(0)
  failed = 0
  const end = loaded(audio)
  audio.currentTime = end - 3
  audio.playbackRate = 2
  await expect.poll(() => audio.error?.code).toBe(MediaError.MEDIA_ERR_NETWORK)
  expect(audio.currentTime).toBeGreaterThan(end - 1)
  expect(failed).toBeLessThan(20)
})

it('fails where it can read no more after it had ended', async () => {
  let away = false
  const audio = await open(readBy(await song('song.wma'), next => away ? gone() : next()))
  await reaches(audio, 0)
  audio.currentTime = audio.duration
  await expect.poll(() => audio.ended).toBe(true)
  away = true
  audio.currentTime = 30
  await expect.poll(() => audio.error?.code).toBe(MediaError.MEDIA_ERR_NETWORK)
})

it('plays a song that has a tag with a large cover in front', async () => {
  const tag = new Uint8Array(10 + 2 ** 21)
  tag.set([0x49, 0x44, 0x33, 3, 0, 0, 1])
  await reaches(await open(new File([tag, await song('song.wma')], 'Tagged.wma')), 0.2)
})

it('fails where a song has no sound', async () => {
  // its header, and too little of what follows
  const audio = await open(new File([(await song('song.wma')).slice(0, 900)], 'Empty.wma'))
  await expect.poll(() => audio.error).not.toBe(null)
})

it('follows a person who drags while nothing answers, and does not ask for every place on the way', async () => {
  let away = false
  let asked = 0
  const audio = await open(readBy(await song('song.wma'), next => {
    asked++
    return away ? never() : next()
  }))
  await reaches(audio, 0)
  away = true
  asked = 0
  const from = performance.now()
  for (let place = 75; place < 85; place += 0.1) {
    audio.currentTime = place
    await new Promise(done => setTimeout(done, 5))
  }
  // ten times a second
  expect(asked).toBeLessThan((performance.now() - from) / 100 + 3)
  away = false
  audio.currentTime = 85
  await reaches(audio, 85.2)
})

it('plays sound alone on the element of a film, and refuses what has a picture', async () => {
  await reaches(await open(await song('song.wma'), 'video'), 0.2)
  const video = await open(await song('test-video.mp4'), 'video')
  await expect.poll(() => video.error).not.toBe(null)
})

it('goes on over damage at which the browser gives up', async () => {
  const whole = new Uint8Array(await (await song('song.m4a')).arrayBuffer())
  const damaged = whole.map((byte, at) => at > whole.length * 0.4 && at < whole.length * 0.5 ? at * at : byte)
  const audio = await openNative(new File([damaged], 'Damaged.m4a', { type: 'audio/mp4' }))
  await reaches(audio, 0)
  audio.currentTime = 3.8
  await reaches(audio, 5.2)
})

it('takes over a song at which the browser stands still, and none that waits or is paused, nor a film', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const standing = async (name: string, element: 'audio' | 'video' = 'audio') => {
    const media = await openNative(await song(name), element)
    await reaches(media, 0)
    // as Safari does at damage, without a word
    media.playbackRate = 0
    return media
  }
  const film = await standing('native-hdr-pq.webm', 'video')
  const paused = await standing('song.webm')
  paused.pause()
  const waiting = await standing('song.webm')
  Object.defineProperty(waiting, 'readyState', { value: HTMLMediaElement.HAVE_CURRENT_DATA })
  const stuck = await standing('song.webm')
  const sources = () => [film, paused, waiting].map(({ src }) => src)
  const before = sources()
  vi.advanceTimersByTime(2000)
  await reaches(stuck, stuck.currentTime + 0.2)
  expect(sources()).toEqual(before)

  // our decoder has nobody to hand it on to
  stuck.playbackRate = 0
  vi.advanceTimersByTime(2000)
  expect(stuck.paused).toBe(false)
  close()
  expect(vi.getTimerCount()).toBe(0)
})

it('takes over a song that has no length for the browser', async () => {
  // as FLAC in Ogg for Safari, which then never plays it
  vi.spyOn(HTMLMediaElement.prototype, 'duration', 'get').mockReturnValueOnce(0)
  const audio = await openNative(await song('song.webm'))
  await expect.poll(() => audio.disableRemotePlayback).toBe(true)
  await reaches(audio, 0.2)
})

it('throws nothing where a song is closed as its first sound goes in', async () => {
  const thrown = vi.fn()
  window.addEventListener('unhandledrejection', thrown)
  const { appendBuffer } = SourceBuffer.prototype
  vi.spyOn(SourceBuffer.prototype, 'appendBuffer').mockImplementationOnce(appendBuffer).mockImplementationOnce(function (this: SourceBuffer, piece) {
    appendBuffer.call(this, piece)
    close()
  })
  await openNative(await song('song.wma'))
  await expect.poll(() => closers.length).toBe(0)
  await reaches(await openNative(await song('song.wma')), 0)
  expect(thrown).not.toHaveBeenCalled()
  window.removeEventListener('unhandledrejection', thrown)
})
