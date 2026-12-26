import { describe, expect, it, vi } from 'vite-plus/test'
import { server } from 'vite-plus/test/browser'

import { isFilling } from '../../../src/lib/engine/playback'
import { garbleLength, garbleStart, PICTURE, play, wait } from './damaged-film.fixture'

describe('a film whose rest is damaged', () => {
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

  // At 19.16 s Firefox is still seeking when the damaged last group shortens the film to 18.226 s.
  it.each([
    ['step-tone.mkv', 57, 59],
    ['long-gop.mkv', 3, 20],
    ['long-gop.mkv', 19.16, 20],
    // Past the failed keyframe the new end can fall exactly between pieces.
    ['long-gop.mkv', 21.5, 20],
  ] as const)('ends when only its last moments are damaged (%s from %s s)', async (name, start, end) => {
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
