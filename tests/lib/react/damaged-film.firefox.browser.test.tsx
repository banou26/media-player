import { afterEach, describe, expect, it, onTestFinished, vi } from 'vite-plus/test'
import { server } from 'vite-plus/test/browser'
import { cleanup } from 'vitest-browser-react'

import { garbleData, garbleLength, garbleStart, PICTURE, play, SOUND, wait } from './damaged-film.fixture'

afterEach(() => { vi.restoreAllMocks() })

const inChromium = it.skipIf(server.browser === 'firefox')

describe('a film with damaged spots', () => {
  it.each(['auto', 'software'] as const)('goes on behind each of them, and shows what lies between (%s)', async (videoDecode) => {
    const { container, video } = await play(3, (bytes, at) => {
      for (const time of [4, 8]) garbleData(bytes, at(PICTURE, time))
      for (const time of [6.4, 10.4]) garbleData(bytes, at(SOUND, time))
    }, { videoDecode })
    for (const second of [5, 7, 9, 11]) await expect.poll(() => Math.floor(video.currentTime), wait).toBe(second)
    expect(!!container.querySelector('[data-software-video]')).toBe(videoDecode === 'software')
  }, 150_000)

  // the player's own decoder, which is the same in every browser
  inChromium('goes on with the picture behind one that the software decoder refuses', async () => {
    const { container, message } = await play(3, (bytes, at) => garbleLength(bytes, at(PICTURE, 5)), { videoDecode: 'software' })
    const canvas = container.querySelector<HTMLCanvasElement>('[data-software-video]')!
    await expect.poll(() => Number(canvas.dataset.ptsMs), wait).toBeGreaterThan(6_000)
    expect(message()).toBeUndefined()
  }, 150_000)

  inChromium.each([[15, 'goes on to the first picture that the software decoder can show'], [60, 'says so when it can show none']])('(%i s of damage) %s', async (seconds) => {
    const { container, video, message } = await play(0, (bytes, _, packets) => {
      for (const packet of packets) if (packet.track === PICTURE && packet.time < seconds) garbleLength(bytes, packet)
    }, { videoDecode: 'software' })
    if (seconds === 60) return expect.poll(message, wait).toBe('Playback failed')
    video.playbackRate = 4
    const canvas = container.querySelector<HTMLCanvasElement>('[data-software-video]')!
    await expect.poll(() => Number(canvas.dataset.ptsMs), wait).toBeGreaterThan((seconds + 1) * 1000)
    expect(message()).toBeUndefined()
  }, 150_000)

  it('plays up to one that the browser refuses long before, and over another on the way there', async () => {
    const { video } = await play(3, (bytes, at) => {
      garbleLength(bytes, at(PICTURE, 9))
      garbleData(bytes, at(SOUND, 7.4))
    })
    for (const second of [6, 8, 10]) await expect.poll(() => Math.floor(video.currentTime), wait).toBe(second)
  }, 150_000)

  it('starts behind one that is longer than what it starts with', async () => {
    const { container, video } = await play(0, (bytes, _, packets) => {
      for (const packet of packets) if (packet.track === SOUND && packet.time < 3) garbleData(bytes, packet)
    })
    await expect.poll(() => video.currentTime, wait).toBeGreaterThan(4)
    expect(container.querySelector('[data-software-video]')).toBeNull()
  }, 150_000)

  // as of a download that is not complete. The player's own decoder looks for a picture in the first 300
  it.each([3, 15])('leaves a film to the browser that has no picture in its first %i s', async (seconds) => {
    const { container, video, message } = await play(0, (bytes, _, packets) => {
      for (const { track, time, data, size } of packets) if (track === PICTURE && time < seconds) bytes.fill(0, data, data + size)
    })
    await expect.poll(() => video.currentTime, wait).toBeGreaterThan(seconds + 1.5)
    expect(container.querySelector('[data-software-video]')).toBeNull()
    expect(message()).toBeUndefined()
  }, 150_000)

  it('goes on behind one after a jump to right behind it', async () => {
    const { video } = await play(45.5, (bytes, at) => garbleLength(bytes, at(PICTURE, 45)))
    await expect.poll(() => Math.floor(video.currentTime), wait).toBe(47)
  }, 150_000)

  it('goes on behind several keyframes in a row after a jump to right behind one of them', async () => {
    const { video } = await play(0, (bytes, _, packets) => {
      for (const packet of packets) if (packet.track === PICTURE && packet.time >= 29 && packet.time < 33) garbleStart(bytes, packet)
    })
    video.currentTime = 30.2
    await expect.poll(() => Math.floor(video.currentTime), wait).toBe(35)
  }, 150_000)

  it('goes on at the next keyframe where they are 10 s apart, and shows what comes before', async () => {
    const { video } = await play(0, (bytes, at) => garbleLength(bytes, at(PICTURE, 10)), { name: 'long-gop.mkv' })
    const jumps: number[] = []
    video.addEventListener('seeking', () => jumps.push(video.currentTime))
    video.playbackRate = 4
    await expect.poll(() => video.currentTime > 6 && video.currentTime < 10, wait).toBe(true)
    // a busy Firefox plays on for up to a second behind 10 s before it says that it failed
    await expect.poll(() => video.currentTime, wait).toBeGreaterThan(21)
    expect(jumps.at(-1)).toBeGreaterThan(20)
  }, 150_000)

  // Chrome refuses the piece with the damaged keyframe, long before the film gets there
  it.skipIf(server.browser === 'chromium')('goes on behind one that it stands in, right behind what can be shown', async () => {
    const { video } = await play(9.4, (bytes, at) => garbleLength(bytes, at(PICTURE, 10)), { name: 'long-gop.mkv' })
    video.pause()
    for (let failures = 0; failures < 3; failures++) {
      // a new start begins at 0 and goes there
      await expect.poll(() => video.currentTime > 9 && video.readyState, wait).toBeGreaterThan(HTMLMediaElement.HAVE_CURRENT_DATA)
      video.dispatchEvent(new Event('error'))
      await expect.poll(() => video.readyState, wait).toBe(HTMLMediaElement.HAVE_NOTHING)
    }
    // the player starts the film anew behind the damaged place, which ends this call
    void video.play().catch(() => {})
    await expect.poll(() => video.currentTime, wait).toBeGreaterThan(21)
  }, 150_000)

  it('shows what comes before one on a slow line, where a film starts with more of it at once', async () => {
    // ten times as slow for the player as for the test
    const now = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => now() * 10)
    const { video } = await play(0, (bytes, at) => garbleLength(bytes, at(PICTURE, 2)), { delay: 100 })
    await expect.poll(() => video.currentTime > 0.5 && video.currentTime < 1, wait).toBe(true)
  }, 150_000)

  it('goes on where the browser stands still without a word', async () => {
    const { video } = await play(3, () => {})
    await expect.poll(() => video.currentTime, wait).toBeGreaterThan(4)
    const restarted = vi.fn()
    video.addEventListener('emptied', restarted)
    video.playbackRate = 0
    const readyState = vi.spyOn(video, 'readyState', 'get').mockReturnValue(HTMLMediaElement.HAVE_CURRENT_DATA)
    // ten times as slow for the player as for the test
    const now = performance.now.bind(performance)
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() * 10)
    await expect.poll(() => restarted.mock.calls.length, wait).toBe(1)
    readyState.mockRestore()
    clock.mockRestore()
    video.playbackRate = 1
    await expect.poll(() => video.currentTime, wait).toBeGreaterThan(6)
  }, 150_000)

  // Firefox refuses no piece
  inChromium('goes on though the browser says that it ended, as Chrome sometimes does right before it says that it failed', async () => {
    const heard = vi.fn()
    const { get, set } = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!
    document.addEventListener('error', ({ target }) => {
      const video = target as HTMLVideoElement
      let ended = true
      Object.defineProperties(video, {
        ended: { get: () => ended },
        currentTime: { get: () => ended ? video.duration : get!.call(video), set: (time: number) => { ended = false; set!.call(video, time) } },
      })
      video.addEventListener('ended', heard)
      for (const type of ['pause', 'ended']) video.dispatchEvent(new Event(type))
    }, { capture: true, once: true })
    const { video } = await play(3, (bytes, at) => garbleLength(bytes, at(PICTURE, 6)))
    await expect.poll(() => Math.floor(video.currentTime), wait).toBe(7)
    expect(heard).not.toHaveBeenCalled()
  }, 150_000)
})

// as Chrome 160 on Linux with HEVC and an NVIDIA card, which says before that it can
it('decodes a film itself of which the browser can show nothing', async () => {
  const silenced = vi.spyOn(SourceBuffer.prototype, 'changeType')
  const append = SourceBuffer.prototype.appendBuffer
  vi.spyOn(SourceBuffer.prototype, 'appendBuffer').mockImplementation(function (this: SourceBuffer, data) {
    if (document.querySelector('[data-software-video]')) return append.call(this, data)
    const bytes = new Uint8Array(data as ArrayBuffer).slice()
    const view = new DataView(bytes.buffer)
    for (let box = 0; box < bytes.length; box += view.getUint32(box)) {
      if (view.getUint32(box + 4) !== 0x6d646174) continue
      // the first picture in there, behind what else H.264 may begin with
      let unit = box + 8
      while (![1, 5].includes(bytes[unit + 4]! & 31)) unit += 4 + view.getUint32(unit)
      for (let i = 5; i < 35; i++) bytes[unit + i] = i * 73 + 19
    }
    append.call(this, bytes)
  })
  let failures = 0
  const places: number[] = []
  const listening = new AbortController()
  onTestFinished(() => listening.abort())
  document.addEventListener('error', ({ target }) => { if (target instanceof HTMLVideoElement) failures++ }, { capture: true, signal: listening.signal })
  document.addEventListener('timeupdate', ({ target }) => {
    const { paused, readyState, currentTime } = target as HTMLVideoElement
    if (!paused && readyState > 2) places.push(currentTime)
  }, { capture: true, signal: listening.signal })
  const { container, video, message } = await play(0, () => {}, { name: 'long-gop.mkv' })
  await expect.poll(() => video.currentTime, wait).toBeGreaterThan(2)
  expect(container.querySelector('[data-software-video]')).not.toBeNull()
  expect(message()).toBeUndefined()
  expect(silenced).not.toHaveBeenCalled()
  expect(places[0], 'it does not begin where it was opened').toBeLessThan(1)
  expect(failures).toBe(4)
  // the next one in that format
  await cleanup()
  failures = 0
  const next = await play(0, () => {})
  await expect.poll(() => next.video.currentTime, wait).toBeGreaterThan(1)
  expect(failures).toBe(1)
}, 150_000)

// Behind such a keyframe the pictures refer to ones that a decoder has not seen after a jump. Chromium's fails there.
it('goes on where the viewer jumped to in a film whose keyframes are followed by pictures from before them', async () => {
  const { video, message } = await play(0, () => {}, { name: 'open-groups.mkv' })
  for (const time of [13, 9]) {
    video.currentTime = time
    await expect.poll(() => Math.floor(video.currentTime), wait).toBe(time + 1)
  }
  expect(message()).toBeUndefined()
}, 150_000)
