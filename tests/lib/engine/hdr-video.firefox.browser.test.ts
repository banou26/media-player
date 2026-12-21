import type { VideoInfo } from 'libav-wasm'

import { afterEach, expect, it } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import { AMBIENT_BARS_FILTER_DEFAULT } from '../../../src/lib/ambient'
import { playerAssets } from '../../../src/asset-urls'
import { subscribeAmbientVideo } from '../../../src/lib/engine/ambient'
import { showHdrAsSdr } from '../../../src/lib/engine/hdr-video'
import { createPictureInPicture } from '../../../src/lib/engine/picture-in-picture'
import { startPlayback } from '../../../src/lib/engine/playback'

/** The browser this is for. Chromium converts by itself, and must be left alone. */
const linuxFirefox = /X11;.*Firefox/.test(navigator.userAgent)

// On a display without a GPU, Firefox would rightly leave HDR alone. This is its answer with WebGL off, which says nothing.
let webgl: unknown = null
const { getContext } = HTMLCanvasElement.prototype
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: object) {
  return type === 'webgl' ? webgl : getContext.call(this, type, options)
} as typeof getContext

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

const mount = () => {
  const stage = document.createElement('div')
  stage.style.cssText = 'position:relative;width:640px;height:360px'
  const video = document.createElement('video')
  video.muted = true
  video.loop = true
  video.style.cssText = 'width:100%;height:100%'
  const subtitles = document.createElement('div')
  subtitles.style.cssText = 'position:absolute;inset:0'
  stage.append(video, subtitles)
  document.body.append(stage)
  cleanups.push(() => stage.remove())
  return { video, stage, subtitles }
}

const open = async (fixture: string) => {
  const bytes = await (await fetch(fixture)).arrayBuffer()
  const player = mount()
  const controller = await startPlayback({
    ...playerAssets, videoElement: player.video, subtitleContainer: player.subtitles,
    read: async (offset, size) => bytes.slice(offset, offset + size), length: bytes.byteLength,
  })
  cleanups.push(controller.destroy)
  await expect.poll(() => player.video.readyState, { timeout: 8000 }).toBeGreaterThanOrEqual(2)
  return { ...player, controller }
}

/** The middle of each of the fixture's eight fields, grays first. */
const fields = (source: CanvasImageSource) => {
  const context = Object.assign(document.createElement('canvas'), { width: 320, height: 180 }).getContext('2d')!
  context.drawImage(source, 0, 0, 320, 180)
  return [60, 150].flatMap(y => [40, 120, 200, 280].map(x => [...context.getImageData(x, y, 1, 1).data].slice(0, 3)))
}
const onScreen = async (element: Element) => {
  const png = await page.screenshot({ element, save: false })
  return fields(await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob()))
}
// Firefox's 8-bit copy of a frame is up to 3 values off, and the curve makes that 8
const near = (expected: number[][]) => (actual: number[][]) =>
  expected.every((color, i) => color.every((value, channel) => Math.abs(value - actual[i]![channel]!) <= 10))

const gray = (value: number) => [value, value, value]
/** Black, 100, 203 and 1000 nits, then four sRGB colours as they were before they were encoded. */
const SDR = [gray(0), gray(187), gray(229), gray(255), [150, 37, 39], [47, 129, 59], [49, 65, 154], [134, 101, 82]]

it('shows PQ video as SDR until the player lets go of the element', async () => {
  const { video, stage, controller } = await open('/native-hdr-pq.webm')
  if (!linuxFirefox) return expect(video.style.filter).toBe('')
  await expect.poll(() => onScreen(video), { timeout: 8000 }).toSatisfy(near(SDR))
  // What Firefox hands out. Once this is SDR too, Firefox converts by itself and `hdr-video.ts` can go.
  expect(fields(video)).toSatisfy(near([gray(0), gray(130), gray(148), gray(192)]))
  controller.destroy()
  expect(video.style.filter).toBe('')
  expect(stage.querySelector('svg')).toBeNull()
}, 20_000)

it('shows HLG video as SDR', async () => {
  const { video } = mount()
  video.src = '/native-hdr-pq.webm'
  await expect.poll(() => video.readyState, { timeout: 8000 }).toBeGreaterThanOrEqual(2)
  cleanups.push(showHdrAsSdr(video, { colorTransfer: 'arib-std-b67' } as VideoInfo))
  if (!linuxFirefox) return expect(video.style.filter).toBe('')
  // the grays' values stand for 0, 53, 77 and 206 nits in HLG
  await expect.poll(() => onScreen(video), { timeout: 8000 }).toSatisfy(near([gray(0), gray(139), gray(165), gray(230)]))
}, 20_000)

it('gives ambient light and burn-in the picture on screen', async () => {
  const { video, stage, subtitles } = await open('/native-hdr-pq.webm')
  // the host's own filter is for the page alone
  video.style.filter += ' invert(1)'
  Object.defineProperties(video, { videoWidth: { value: 1920 }, videoHeight: { value: 1080 } })
  const glow = document.createElement('canvas')
  stage.append(glow)
  cleanups.push(subscribeAmbientVideo(video, glow, 'glow', 'stretch', { ...AMBIENT_BARS_FILTER_DEFAULT, blurUnits: 0, saturate: 1, brightness: 1 }))
  const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
  cleanups.push(pip.destroy)
  await video.play()
  await pip.toggle()
  const mirror = stage.querySelectorAll('video')[1]!
  await expect.poll(() => mirror.videoWidth, { timeout: 8000 }).toBe(linuxFirefox ? 1280 : 1920)
  if (!linuxFirefox) {
    // Chromium converts to an SDR white of its own, and Firefox on a Mac hands out the file's values too
    if (!navigator.userAgent.includes('Firefox')) await expect.poll(() => fields(mirror)[3]![1], { timeout: 8000 }).toBeGreaterThan(240)
    return
  }
  await expect.poll(() => fields(mirror), { timeout: 8000 }).toSatisfy(near(SDR))
  // a few pixels wide, so its fields run into each other
  await expect.poll(() => fields(glow)[2]![1], { timeout: 8000 }).toBeGreaterThan(200)
}, 30_000)

const PQ = { colorTransfer: 'smpte2084' } as VideoInfo

it('leaves SDR video, HDR screens and computers without a GPU alone', () => {
  const { video } = mount()
  const filtered = (colorTransfer: string) => {
    const release = showHdrAsSdr(video, { colorTransfer } as VideoInfo)
    const { filter } = video.style
    release()
    return filter.startsWith('url(')
  }
  expect(filtered('smpte2084')).toBe(linuxFirefox)
  expect(filtered('bt709')).toBe(false)
  const { matchMedia } = window
  cleanups.push(() => { window.matchMedia = matchMedia })
  window.matchMedia = () => matchMedia.call(window, 'all')
  expect(filtered('smpte2084')).toBe(false)
  window.matchMedia = matchMedia
  // Firefox 161 without a GPU
  cleanups.push(() => { webgl = null })
  webgl = { getParameter: () => 'llvmpipe, or similar', getExtension: () => null }
  expect(filtered('smpte2084')).toBe(false)
})

it.runIf(linuxFirefox)('keeps to its own entry in a filter the host or another start also writes', () => {
  const { video } = mount()
  video.style.filter = 'none'
  const first = showHdrAsSdr(video, PQ)
  const second = showHdrAsSdr(video, PQ)
  expect(video.style.filter.match(/url/g)).toHaveLength(1)
  video.style.filter += ' brightness(0.5)'
  first()
  expect(video.style.filter.match(/url/g)).toHaveLength(1)
  second()
  expect(video.style.filter).toBe('brightness(0.5)')
  expect(video.dataset.hdrFilter).toBeUndefined()
})

it.runIf(linuxFirefox)('gives up when the filter goes on costing frames', () => {
  let focus = true
  document.hasFocus = () => focus
  cleanups.push(() => { Reflect.deleteProperty(document, 'hasFocus') })
  /** Plays to each second in turn, with that many frames lost so far, and says whether the filter is still on. */
  const play = (...moments: [seconds: number, lost: number, focus?: boolean, width?: number][]) => {
    const { video } = mount()
    let quality = { totalVideoFrames: 0, droppedVideoFrames: 0 }
    video.getVideoPlaybackQuality = () => quality as VideoPlaybackQuality
    cleanups.push(showHdrAsSdr(video, { ...PQ, fps: 60 }))
    return moments.map(([seconds, droppedVideoFrames, focused = true, width = 640]) => {
      video.style.width = `${width}px`
      quality = { totalVideoFrames: seconds * 60, droppedVideoFrames }
      focus = focused
      video.dispatchEvent(new Event('timeupdate'))
      return video.style.filter.startsWith('url(')
    })
  }
  expect(play([2.9, 0], [7.9, 200], [8.1, 200])).toEqual([true, true, false])
  // a computer with a GPU loses frames at the start of a film, and a few later, but is judged once
  expect(play([2.9, 150], [8.1, 160], [20, 700, false], [29, 1200])).toEqual([true, true, true, true])
  // and all of them while the window is covered, which starts the count again
  expect(play([2.9, 0], [6, 180, false], [8.5, 185], [14.5, 190])).toEqual([true, true, true, true])
  expect(play([6, 180, false], [8.5, 200], [14.5, 500])).toEqual([true, true, false])
  // a small picture loses nothing, so full screen starts it again too, though only once
  expect(play([8.1, 0], [9, 0, true, 1280], [17.1, 240, true, 1280])).toEqual([true, true, false])
  expect(play([8.1, 0], [9, 0, true, 1280], [17.1, 20, true, 1280], [30, 700, true, 1280])).toEqual([true, true, true, true])
})
