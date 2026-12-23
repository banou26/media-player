import { afterEach, beforeAll, expect, it, vi } from 'vite-plus/test'
import { cdp } from 'vite-plus/test/browser'

import { createPictureInPicture } from '../../../src/lib/engine/picture-in-picture'
import { softwareSurfaces } from '../../../src/lib/engine/video-surface'

beforeAll(async () => {
  await cdp().send('Emulation.setTouchEmulationEnabled', { enabled: true })
  expect(matchMedia('(pointer: coarse)').matches).toBe(true)
})

const cleanups: (() => void)[] = []
afterEach(() => {
  vi.unstubAllGlobals()
  while (cleanups.length) cleanups.pop()?.()
})

/** A film whose page is behind another app, where no frame callback comes, with its picture in picture on. */
const playBehind = async (film: string, decoded?: HTMLCanvasElement) => {
  const video = Object.assign(document.createElement('video'), { muted: true, src: film })
  if (decoded) softwareSurfaces.set(video, decoded)
  const subtitles = document.createElement('div')
  document.body.append(video, subtitles)
  await video.play()
  video.requestVideoFrameCallback = () => 0
  const drawn = vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage')
  const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
  cleanups.push(() => { pip.destroy(); drawn.mockRestore(); video.remove(); subtitles.remove() })
  await pip.toggle()
  return { video, paints: () => drawn.mock.calls.filter(([source]) => source === (decoded ?? video)).length }
}

it.each([['/long-gop.mkv', 24], ['/frame-step-60.mkv', 30]])('paints %s at %i pictures a second behind another app', async (film, rate) => {
  const { video, paints } = await playBehind(film)
  const [from, before] = [video.currentTime, paints()]
  await expect.poll(() => video.currentTime).toBeGreaterThan(from + 3)
  const painted = (paints() - before) / (video.currentTime - from)
  expect(painted).toBeLessThanOrEqual(rate + 1)
  expect(painted).toBeGreaterThan(rate / 2)
})

it('does not keep painting the picture of a software decoder while the next one is late', async () => {
  const { video, paints } = await playBehind('/normalizer-dialogue.wav', document.createElement('canvas'))
  const [from, before] = [video.currentTime, paints()]
  await expect.poll(() => video.currentTime).toBeGreaterThan(from + 2)
  // 4 a second, for a subtitle that changes
  expect((paints() - before) / (video.currentTime - from)).toBeLessThanOrEqual(5)
})

it('lets no picture wait for a window that takes fewer than the film has', async () => {
  const Generator = (globalThis as any).MediaStreamTrackGenerator
  let taken = 0
  vi.stubGlobal('MediaStreamTrackGenerator', function (options: object) {
    const track = new Generator(options)
    const writer = track.writable.getWriter()
    const write = async (frame: VideoFrame) => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      await writer.write(frame)
      taken++
    }
    return Object.defineProperty(track, 'writable', { value: new WritableStream({ write }) })
  })
  let made = 0
  vi.stubGlobal('VideoFrame', class extends VideoFrame {
    constructor(source: HTMLCanvasElement, init: VideoFrameInit) {
      super(source, init)
      if (source instanceof HTMLCanvasElement) made++
    }
  })
  await playBehind('/long-gop.mkv')
  await expect.poll(() => taken).toBeGreaterThan(15)
  expect(made - taken).toBeLessThanOrEqual(1)
})
