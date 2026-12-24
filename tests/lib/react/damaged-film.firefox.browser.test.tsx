import type { Packet } from '../engine/matroska.fixture'

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { server } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import { isFilling } from '../../../src/lib/engine/playback'
import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'
import { openFilm } from '../engine/matroska.fixture'

const PICTURE = 1
const SOUND = 2

const garble = (bytes: Uint8Array, from: number, size: number) => {
  for (let i = 0; i < size; i++) bytes[from + i] = i * 73 + 19
}
const garbleData = (bytes: Uint8Array, { data, size }: Packet) => garble(bytes, data + (size >> 1), Math.min(400, size >> 1))
/** A decoder can get over damage in the middle of a picture without a word, but not over this. */
const garbleStart = (bytes: Uint8Array, { data }: Packet) => garble(bytes, data + 5, 30)
/** A picture begins with its length in four bytes. Chrome refuses the piece with a wrong one as soon as it is loaded, Firefox fails there. */
const garbleLength = (bytes: Uint8Array, { data }: Packet) => garble(bytes, data, 4)

// each start of a film takes seconds beside the other tests on GitHub's runner, and these start one several times
const wait = { timeout: 60_000, interval: 50 }

/** Plays a film from `start` on and with the damage done to it, one of 60 s with a keyframe every second. A read takes `delay` ms. */
const play = async (
  start: number, damage: (bytes: Uint8Array, at: (track: number, time: number, key?: boolean) => Packet, packets: Packet[]) => void,
  { name = 'step-tone.mkv', delay = 0, videoDecode = 'auto' }: { name?: string, delay?: number, videoDecode?: 'auto' | 'software' } = {},
) => {
  const { bytes, packets } = await openFilm(name)
  const reads: number[] = []
  damage(bytes, (track, time, key = true) => packets.find((packet) => packet.track === track && packet.time >= time && packet.key === key)!, packets)
  const container = document.createElement('div')
  container.style.cssText = 'width: 640px; height: 360px;'
  document.body.append(container)
  await render(
    <MediaPlayer
      {...playerAssets}
      size={bytes.byteLength}
      read={async (offset, size) => {
        reads.push(offset)
        await new Promise((resolve) => setTimeout(resolve, delay))
        return bytes.slice(offset, offset + size).buffer
      }}
      bufferSize={16_384}
      videoDecode={videoDecode}
      autoplay
      thumbnailsEnabled={false}
    />,
    { container },
  )
  const video = container.querySelector('video')!
  video.muted = true
  await expect.poll(() => video.readyState, wait).toBeGreaterThan(HTMLMediaElement.HAVE_CURRENT_DATA)
  if (start) video.currentTime = start
  return {
    container, video, reads,
    message: () => container.querySelector('[role=alert]')?.textContent,
    slowDown: (ms: number) => { delay = ms },
  }
}

afterEach(() => { vi.restoreAllMocks() })

describe('a film with damaged spots', () => {
  it.each(['auto', 'software'] as const)('goes on behind each of them, and shows what lies between (%s)', async (videoDecode) => {
    const { container, video } = await play(3, (bytes, at) => {
      for (const time of [4, 8]) garbleData(bytes, at(PICTURE, time))
      for (const time of [6.4, 10.4]) garbleData(bytes, at(SOUND, time))
    }, { videoDecode })
    for (const second of [5, 7, 9, 11]) await expect.poll(() => Math.floor(video.currentTime), wait).toBe(second)
    expect(!!container.querySelector('[data-software-video]')).toBe(videoDecode === 'software')
  }, 150_000)

  it('goes on with the picture behind one that the software decoder refuses', async () => {
    const { container, message } = await play(3, (bytes, at) => garbleLength(bytes, at(PICTURE, 5)), { videoDecode: 'software' })
    const canvas = container.querySelector<HTMLCanvasElement>('[data-software-video]')!
    await expect.poll(() => Number(canvas.dataset.ptsMs), wait).toBeGreaterThan(6_000)
    expect(message()).toBeUndefined()
  }, 150_000)

  it('says that the picture of the rest cannot be shown, until the viewer goes back', async () => {
    const { container, video, message } = await play(3, (bytes, _, packets) => {
      for (const packet of packets) if (packet.track === PICTURE && packet.time >= 5) garbleLength(bytes, packet)
    }, { videoDecode: 'software' })
    await expect.poll(message, wait).toBe('Playback failed')
    video.pause()
    video.currentTime = 3
    await expect.poll(message, wait).toBeUndefined()
    const canvas = container.querySelector<HTMLCanvasElement>('[data-software-video]')!
    await expect.poll(() => Number(canvas.dataset.ptsMs), wait).toBeLessThan(3_100)
  }, 150_000)

  it('plays up to one that the browser refuses long before, and over another on the way there', async () => {
    const { video } = await play(3, (bytes, at) => {
      garbleLength(bytes, at(PICTURE, 9))
      garbleData(bytes, at(SOUND, 7.4))
    })
    for (const second of [6, 8, 10]) await expect.poll(() => Math.floor(video.currentTime), wait).toBe(second)
  }, 150_000)

  it('goes on behind one after a jump to right behind it', async () => {
    const { video } = await play(45.5, (bytes, at) => garbleLength(bytes, at(PICTURE, 45)))
    await expect.poll(() => Math.floor(video.currentTime), wait).toBe(47)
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

  it('stops with a message when nothing of the rest can be shown, until the viewer goes back', async () => {
    const { video, message } = await play(3, (bytes, at) => { bytes.fill(0, at(PICTURE, 5).data) })
    await expect.poll(message, wait).toBe('Playback failed')
    expect(video.currentTime).toBeGreaterThan(4)
    video.currentTime = 3
    await expect.poll(message, wait).toBeUndefined()
  }, 150_000)

  it('stops with a message after a jump behind the place where the file breaks off', async () => {
    const { video, message } = await play(30, (bytes, at) => { bytes.fill(0, at(PICTURE, 5.5, false).data) })
    const failed = vi.fn()
    video.addEventListener('error', failed)
    await expect.poll(message, wait).toBe('Playback failed')
    expect(failed.mock.calls.length).toBeLessThan(4)
  }, 150_000)

  // Firefox gets over a damaged keyframe by itself, or drops it without a word
  it.skipIf(server.browser === 'firefox').each([['start', garbleStart], ['length', garbleLength]])('stops within seconds where the %s of every keyframe of the rest is damaged, without reading all of it', async (_, garbleKey) => {
    let far: number[] = []
    const { video, reads, message } = await play(3, (bytes, at) => {
      for (let time = 5; time < 60; time++) garbleKey(bytes, at(PICTURE, time))
      far = [at(PICTURE, 45).element, at(PICTURE, 50).element]
    })
    // the previews ask at any time, also between two of its attempts
    let refused: unknown
    const asks = setInterval(() => { try { isFilling(video) } catch (error) { refused = error } }, 20)
    await expect.poll(message, wait).toBe('Playback failed')
    clearInterval(asks)
    expect(refused).toBeUndefined()
    expect(reads.filter((offset) => offset > far[0]! && offset < far[1]!)).toEqual([])
  }, 150_000)

  // Firefox refuses no piece
  it.skipIf(server.browser === 'firefox')('goes on though the browser says that it ended, as Chrome sometimes does right before it says that it failed', async () => {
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

  it.each([['step-tone.mkv', 57, 59], ['long-gop.mkv', 3, 20]])('ends when only its last moments are damaged (%s)', async (name, start, end) => {
    const { video } = await play(start, (bytes, at) => garbleLength(bytes, at(PICTURE, end)), { name })
    video.playbackRate = 4
    await expect.poll(() => video.ended, wait).toBe(true)
    expect(video.currentTime).toBeGreaterThan(end - 4)
  }, 150_000)

  it('ends there, too, where the browser failed over them early, while the film stood at the end of the piece before', async () => {
    const { video, slowDown } = await play(57.9, (bytes, at) => garbleLength(bytes, at(PICTURE, 59)))
    const soon = { ...wait, interval: 1 }
    // what Firefox does on a busy computer
    for (let failures = 0; failures < 4; failures++) {
      await expect.poll(() => video.buffered.length && Math.round(video.currentTime * 10), soon).toBe(579)
      video.dispatchEvent(new Event('error'))
      await expect.poll(() => video.buffered.length, soon).toBe(0)
    }
    slowDown(300)
    await expect.poll(() => video.ended, wait).toBe(true)
  }, 150_000)
})

// Behind such a keyframe the pictures refer to ones that a decoder has not seen after a jump. Chromium's fails there.
it('goes on where the viewer jumped to in a film whose keyframes are followed by pictures from before them', async () => {
  const { video, message } = await play(0, () => {}, { name: 'open-groups.mkv' })
  for (const time of [13, 9]) {
    video.currentTime = time
    await expect.poll(() => Math.floor(video.currentTime), wait).toBe(time + 1)
  }
  expect(message()).toBeUndefined()
}, 150_000)
