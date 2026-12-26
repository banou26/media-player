import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { AMBIENT_BARS_FILTER_DEFAULT } from '../../../src/lib/ambient'
import { playerAssets } from '../../../src/asset-urls'
import { startPlayback, type PlaybackOptions } from '../../../src/lib/engine/playback'
import { subscribeAmbientVideo } from '../../../src/lib/engine/ambient'
import { createPictureInPicture } from '../../../src/lib/engine/picture-in-picture'
import { softwareFrame } from '../../../src/lib/engine/video-surface'
import { painted } from '../react/subtitle-surface.fixture'
import { slowDecoder } from './slow-decoder.fixture'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

const open = async (
  fixture: string, videoDecode?: PlaybackOptions['videoDecode'], slow?: { bufferSize: number, load: () => Promise<void> }, container = 'mkv',
  libavWorkerUrl = playerAssets.libavWorkerUrl,
) => {
  const bytes = await (await fetch('/' + fixture + '.' + container)).arrayBuffer()
  const stage = document.createElement('div')
  stage.style.cssText = 'position:relative;width:640px;height:480px'
  const video = document.createElement('video')
  video.muted = true
  video.style.cssText = 'width:100%;height:100%'
  const subtitles = document.createElement('div')
  subtitles.style.cssText = 'position:absolute;inset:0'
  stage.append(video, subtitles)
  document.body.append(stage)
  cleanups.push(() => stage.remove())
  const controller = await startPlayback({
    ...playerAssets, libavWorkerUrl, publicPath: new URL(playerAssets.publicPath, location.href).href,
    videoElement: video, subtitleContainer: subtitles, videoDecode,
    read: async (offset, size) => {
      await slow?.load()
      return bytes.slice(offset, offset + size)
    },
    length: bytes.byteLength, bufferSize: slow?.bufferSize,
  })
  cleanups.push(controller.destroy)
  await expect.poll(() => video.readyState, { timeout: 8000 }).toBeGreaterThanOrEqual(2)
  const canvas = stage.querySelector<HTMLCanvasElement>('[data-software-video]')
  return { video, stage, subtitles, canvas, controller }
}

const pixel = (source: HTMLCanvasElement | HTMLVideoElement) => {
  const ctx = document.createElement('canvas').getContext('2d')!
  ctx.drawImage(source, 0, 0, 1, 1)
  return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
}

it('plays Hi10P on audio MSE and lands both paused seeks at the new PTS with subtitles', async () => {
  // Chrome for Testing on macOS decodes High 10. Simulate a browser
  // without that profile, while leaving the audio and muxer real.
  const supports = MediaSource.isTypeSupported.bind(MediaSource)
  const codecs = vi.spyOn(MediaSource, 'isTypeSupported').mockImplementation(type => !/avc1\.6e/i.test(type) && supports(type))
  cleanups.push(() => codecs.mockRestore())
  const { video, canvas, controller, subtitles } = await open('software-hi10')
  expect(video.videoWidth).toBe(0)
  // Headless Firefox on Linux can have only the 2D renderer.
  if (!canvas?.getContext('webgl2')) {
    expect(document.createElement('canvas').getContext('webgl2')).toBeNull()
    expect(canvas?.getContext('2d')).toBeTruthy()
  }
  expect(pixel(canvas!)[0]).toBeGreaterThan(220)
  expect(canvas!.width).toBe(427)
  expect(subtitles.clientHeight).toBeCloseTo(360, -1)
  expect(await painted(() => subtitles.querySelector('canvas'), 5000)).toBeTruthy()
  await video.play()
  await expect.poll(() => video.currentTime).toBeGreaterThan(0.15)
  video.pause()
  await controller.prepareSeek(2.2)
  video.currentTime = 2.2
  await expect.poll(() => pixel(canvas!)[2]).toBeGreaterThan(220)
  // the picture that is on there
  expect(Number(canvas!.dataset.ptsMs)).toBeCloseTo(2167, -1)
  video.currentTime = 1.1
  await expect.poll(() => pixel(canvas!)[1], { timeout: 4000 }).toBeGreaterThan(220)
  expect(Number(canvas!.dataset.ptsMs)).toBeLessThan(1150)
  expect(video.paused).toBe(true)
  expect(video.error).toBeNull()
}, 20000)

// in real time: a machine with no time to spare shows the picture late
it('falls back after a Part 2 muxer rejection and paints in sync with audio', { retry: 2 }, async () => {
  const { video, canvas } = await open('software-mpeg4')
  expect(video.videoWidth).toBe(0)
  expect(pixel(canvas!)[0]).toBeGreaterThan(220)
  await video.play()
  await expect.poll(() => pixel(canvas!)[1], { timeout: 4000 }).toBeGreaterThan(220)
  expect(Math.abs(Number(canvas!.dataset.ptsMs) - video.currentTime * 1000)).toBeLessThan(150)
})

it('keeps a native clock for forced software video without audio through pause, seek and EOF', async () => {
  const { video, canvas, controller } = await open('software-silent', 'software')
  expect(controller.audioMimeType).toBeFalsy()
  expect(video.videoWidth).toBe(0)
  expect(pixel(canvas!)[0]).toBeGreaterThan(220)
  await video.play()
  await expect.poll(() => video.currentTime).toBeGreaterThan(0.1)
  video.pause()
  video.currentTime = 2.3
  await expect.poll(() => pixel(canvas!)[2]).toBeGreaterThan(220)
  expect(video.paused).toBe(true)
  expect(video.currentTime).toBeCloseTo(2.3)
  video.playbackRate = 2
  await video.play()
  await expect.poll(() => video.ended, { timeout: 4000 }).toBe(true)
  expect(video.currentTime).toBeCloseTo(4, 1)
}, 15000)

it('shows each part of a broadcast in the shape it has, with the subtitles over just that', async () => {
  const { video, canvas, subtitles } = await open('two-shapes', 'software', undefined, 'ts')
  const shown = expect.poll(() => [canvas!.width, canvas!.height, subtitles.clientWidth, subtitles.clientHeight], { timeout: 8000 })
  const [wide, narrow] = [[427, 240, 640, 360], [320, 240, 640, 480]]
  await shown.toEqual(wide)
  video.currentTime = 3
  await shown.toEqual(narrow)
  video.currentTime = 1.5
  await shown.toEqual(wide)
  await video.play()
  await shown.toEqual(narrow)
}, 40_000)

it('does not start on the sound of a film whose picture it cannot decode', async () => {
  await expect(open('software-av1', 'software')).rejects.toThrow('This browser cannot play the codecs in this file: AV1')
  expect(document.querySelector('video')!.hasAttribute('src')).toBe(false)
}, 15000)

it('says at once that it cannot play an encrypted film', async () => {
  await expect(open('encrypted', undefined, undefined, 'mp4')).rejects.toThrow('This browser cannot play the codecs in this file: CENC')
}, 15000)

it('plays a film of which one sound is encrypted, and says at once when there is no other', async () => {
  const film = new Uint8Array(await (await fetch('/two-sounds.mp4')).arrayBuffer())
  const list = new TextDecoder('latin1').decode(film)
  const [first, second] = [...list.matchAll(/(?:stsd[^]{12})mp4a/g)].map(({ index }) => index + 16)
  const locked = (...sounds: number[]) => {
    for (const sound of sounds) film.set(new TextEncoder().encode('enca'), sound)
    vi.spyOn(window, 'fetch').mockResolvedValueOnce(new Response(film.slice()))
    return open('two-sounds', undefined, undefined, 'mp4')
  }
  const { video } = await locked(second!)
  await expect.poll(() => video.readyState).toBeGreaterThan(1)
  await expect(locked(first!, second!)).rejects.toThrow('This browser cannot play the codecs in this file: CENC')
}, 15000)

describe('on a computer that takes 70 ms for a picture, of which the film has 24 a second', () => {
  const start = async (fixture: string) => {
    const { video, canvas, controller } = await open(fixture, 'software', undefined, 'mkv', slowDecoder(70))
    const picture = () => Number(canvas!.dataset.ptsMs)
    await expect.poll(picture).toBeGreaterThanOrEqual(0)
    /** How far the picture on screen is from the sound, in ms. */
    const off = () => Math.round(Math.abs(video.currentTime * 1000 - picture()))
    return { video, controller, picture, off }
  }

  it('keeps the picture with the sound, up to the last one', async () => {
    const { video, picture, off } = await start('software-silent')
    // looked at all the time, or a picture that stands still would go unseen
    const seen: number[] = []
    const watch = setInterval(() => seen.push(off()), 20)
    cleanups.push(() => clearInterval(watch))
    await video.play()
    await expect.poll(() => video.ended, { timeout: 8000 }).toBe(true)
    // the keyframes are a second apart
    expect(Math.max(...seen), seen.join()).toBeLessThan(1300)
    await expect.poll(picture, { timeout: 4000 }).toBeGreaterThan(3950)

    // while the film is paused there is time for the very picture
    video.currentTime = 2.7
    await expect.poll(picture, { timeout: 5000 }).toBeLessThan(3950)
    expect(picture()).toBeCloseTo(2667, -1)
  }, 25000)

  it('goes on from the next keyframe after a jump, where the sound is before the decoder', async () => {
    // keyframes at 0 and 10.01 s
    const { video, controller, picture, off } = await start('frame-step')
    video.playbackRate = 2
    await video.play()
    await controller.prepareSeek(7)
    video.currentTime = 7
    await expect.poll(picture, { timeout: 2000 }).toBe(10010)
    // a short pause does not hold it up with the 12 s of work for the picture of that time
    video.pause()
    await new Promise(resolve => setTimeout(resolve, 500))
    await video.play()
    await expect.poll(() => video.currentTime, { timeout: 5000 }).toBeGreaterThan(10.5)
    expect(picture()).toBeGreaterThan(10010)
    expect(off()).toBeLessThan(900)
  }, 25000)

  it('shows the picture of the time it is paused at, also where the decoder has gone on after it', async () => {
    const { video, controller, picture, off } = await start('frame-step')
    const pauseAndLook = async () => {
      video.pause()
      expect(off()).toBeGreaterThan(500)
      await expect.poll(off, { timeout: 8000 }).toBeLessThan(50)
      const at = video.currentTime
      await video.play()
      await expect.poll(() => video.currentTime).toBeGreaterThan(at + 0.2)
    }
    await video.play()
    // the picture stands still by then, until the keyframe at 10.01 s
    await expect.poll(() => video.currentTime, { timeout: 5000 }).toBeGreaterThan(2)
    await pauseAndLook()
    // that keyframe's picture is there already
    await controller.prepareSeek(1)
    video.currentTime = 1
    await expect.poll(picture, { timeout: 2000 }).toBe(10010)
    await pauseAndLook()
  }, 25000)
})

it('shows the pictures on the way to the sound after a jump', async () => {
  // fast enough at 20 ms a picture, but there are 72 between the last keyframe and the jump
  const { video, canvas } = await open('frame-step', 'software', undefined, 'mkv', slowDecoder(20))
  const picture = () => Number(canvas!.dataset.ptsMs)
  const behind = () => video.currentTime * 1000 - picture()
  await video.play()
  video.currentTime = 13
  await expect.poll(picture, { timeout: 5000, interval: 10 }).toBeGreaterThan(12990)
  expect(behind()).toBeGreaterThan(500)
  let last = performance.now(), longest = 0
  video.addEventListener(softwareFrame, () => {
    longest = Math.max(longest, performance.now() - last)
    last = performance.now()
  })
  // a slow machine is only a little faster than the film
  await expect.poll(behind, { timeout: 20_000, interval: 10 }).toBeLessThan(100)
  expect(longest).toBeLessThan(300)
}, 30_000)

it('samples the software picture for ambient light and burn-in PiP', async () => {
  const { video, stage, subtitles } = await open('software-mpeg4')
  const glow = document.createElement('canvas')
  stage.append(glow)
  cleanups.push(subscribeAmbientVideo(video, glow, 'glow', 'average', AMBIENT_BARS_FILTER_DEFAULT))
  await expect.poll(() => pixel(glow)[0]).toBeGreaterThan(120)
  const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
  cleanups.push(pip.destroy)
  await pip.toggle()
  const mirror = stage.querySelectorAll('video')[1]
  expect(mirror.videoWidth).toBe(427)
  expect(mirror.videoHeight).toBe(240)
  await expect.poll(() => pixel(mirror)[0]).toBeGreaterThan(200)
  await video.play()
  await expect.poll(() => pixel(mirror)[1], { timeout: 4000 }).toBeGreaterThan(200)
  await expect.poll(() => pixel(glow)[1]).toBeGreaterThan(120)
}, 15000)

it('goes on with the picture while the next piece of the film loads', async () => {
  let shown = 0
  let plays = false
  const shownMeanwhile: number[] = []
  // a piece is 2.8 s of the film
  const { video } = await open('step-tone', 'software', { bufferSize: 64 << 10, load: async () => {
    const [before, counts] = [shown, plays]
    await new Promise((resolve) => setTimeout(resolve, 1_800))
    if (counts) shownMeanwhile.push(shown - before)
  } })
  video.addEventListener(softwareFrame, () => { shown++ })
  await video.play()
  plays = true
  await expect.poll(() => shownMeanwhile.length, { timeout: 30_000 }).toBe(2)
  // of 43, and no more than the five that are decoded already where the picture stands meanwhile
  expect(Math.min(...shownMeanwhile)).toBeGreaterThan(5)
})

it('keeps the screen on while it plays in a page that is seen', async () => {
  const locks = new Set<EventTarget>()
  const letGo = (lock: EventTarget) => { if (locks.delete(lock)) lock.dispatchEvent(new Event('release')) }
  const request = vi.fn(async () => {
    const lock = Object.assign(new EventTarget(), { release: async () => letGo(lock) })
    locks.add(lock)
    return lock
  }).mockRejectedValueOnce(new DOMException('Not now', 'NotAllowedError'))
  Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true })
  const hidden = vi.spyOn(document, 'hidden', 'get')
  cleanups.push(() => { Reflect.deleteProperty(navigator, 'wakeLock'); hidden.mockRestore() })
  const show = (seen: boolean) => {
    hidden.mockReturnValue(!seen)
    // the browser lets go of them all by itself
    if (!seen) locks.forEach(letGo)
  }

  const { video, controller } = await open('software-mpeg4')
  await video.play()
  await expect.poll(() => video.currentTime).toBeGreaterThan(0.2)
  expect(request, 'it asks again and again after a refusal').toHaveBeenCalledTimes(1)
  await new Promise((resolve) => { video.addEventListener('pause', resolve, { once: true }); video.pause() })
  await video.play()
  await expect.poll(() => locks.size).toBe(1)
  show(false)
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(locks.size, 'it holds one that nobody needs').toBe(0)
  show(true)
  await expect.poll(() => locks.size).toBe(1)
  video.pause()
  await expect.poll(() => locks.size).toBe(0)
  await video.play()
  await expect.poll(() => locks.size).toBe(1)
  controller.destroy()
  await expect.poll(() => locks.size).toBe(0)
})

it('shows the pictures in a picture in picture window whose page is hidden', async () => {
  const timers = vi.spyOn(window, 'setInterval')
  cleanups.push(() => timers.mockRestore())
  const { video } = await open('software-mpeg4')
  await expect.poll(() => video.buffered.end(0)).toBeGreaterThan(3.9)
  // the timer that loads the film draws some of them too
  timers.mock.results.forEach(({ value }) => clearInterval(value))
  // a hidden page gets no animation frame
  const frames = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  Object.defineProperty(document, 'pictureInPictureElement', { value: video, configurable: true })
  cleanups.push(() => { frames.mockRestore(); Reflect.deleteProperty(document, 'pictureInPictureElement') })
  let shown = 0
  video.addEventListener(softwareFrame, () => { shown++ })
  await video.play()
  await expect.poll(() => shown).toBeGreaterThan(20)
})

it('tone-maps 10-bit PQ HDR frames through software decode onto the SDR canvas', async () => {
  const { video, canvas } = await open('software-hdr-pq', 'software')
  expect(video.videoWidth).toBe(0)
  expect(canvas).toBeTruthy()
  const ctx = document.createElement('canvas').getContext('2d')!
  ctx.drawImage(canvas!, 0, 0, canvas!.width, canvas!.height)
  const sample = (x: number) => ctx.getImageData(Math.floor(x * canvas!.width / 320), Math.floor(canvas!.height / 2), 1, 1).data[0]
  const [p0, p100, p203, p1000] = [40, 120, 200, 280].map(sample)
  expect(p0).toBeLessThanOrEqual(3)
  expect(p100).toBeGreaterThanOrEqual(180)
  expect(p100).toBeLessThanOrEqual(192)
  expect(p203).toBeGreaterThanOrEqual(222)
  expect(p203).toBeLessThanOrEqual(236)
  expect(p1000).toBeGreaterThanOrEqual(250)
}, 15000)

it('passes ordinary 8-bit AVC straight to MSE', async () => {
  const { video, canvas } = await open('test-video')
  expect(canvas).toBeNull()
  expect(video.videoWidth).toBe(320)
}, 15000)
