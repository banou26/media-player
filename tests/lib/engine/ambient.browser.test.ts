import { expect, it, vi } from 'vite-plus/test'

import { AMBIENT_BARS_FILTER_DEFAULT } from '../../../src/lib/ambient'
import { subscribeAmbientVideo } from '../../../src/lib/engine/ambient'
import { pictureChange, pictures } from '../../../src/lib/engine/picture'
import { softwareFrame, softwareSurfaces } from '../../../src/lib/engine/video-surface'

const picture = (color: string) => {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = color
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  return canvas
}

const pixel = (canvas: HTMLCanvasElement) =>
  [...canvas.getContext('2d')!.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data]

it('shares a sampler, drops the old picture on empty and detaches after the last layer', () => {
  const video = document.createElement('video')
  const glow = document.createElement('canvas')
  const bars = document.createElement('canvas')
  const host = document.createElement('div')
  host.style.setProperty('--mp-unit', '10px')
  for (const canvas of [glow, bars]) {
    canvas.style.cssText = 'width:320px;height:180px'
    host.append(canvas)
  }
  document.body.append(host)
  const listen = vi.spyOn(video, 'addEventListener')
  const unlisten = vi.spyOn(video, 'removeEventListener')
  softwareSurfaces.set(video, picture('red'))
  const stopGlow = subscribeAmbientVideo(video, glow, 'glow', 'average', AMBIENT_BARS_FILTER_DEFAULT)
  const stopBars = subscribeAmbientVideo(video, bars, 'bars', 'average', AMBIENT_BARS_FILTER_DEFAULT)
  try {
    const listeners = listen.mock.calls.filter(([event]) => event === softwareFrame)
    expect(listeners).toHaveLength(1)
    expect(pixel(glow)[0]).toBeGreaterThan(150)
    expect(pixel(bars)[0]).toBeGreaterThan(150)

    video.dispatchEvent(new Event('emptied'))
    expect(pixel(glow)[3]).toBe(0)
    expect(pixel(bars)[3]).toBe(0)
    stopGlow()
    softwareSurfaces.set(video, picture('blue'))
    video.dispatchEvent(new Event(softwareFrame))
    expect(pixel(glow)[3]).toBe(0)
    expect(pixel(bars)[2]).toBeGreaterThan(150)

    stopBars()
    expect(unlisten).toHaveBeenCalledWith(softwareFrame, listeners[0]![1])
    softwareSurfaces.set(video, picture('red'))
    video.dispatchEvent(new Event(softwareFrame))
    expect(pixel(bars)[2]).toBeGreaterThan(150)
  } finally {
    stopGlow()
    stopBars()
    softwareSurfaces.delete(video)
    host.remove()
    vi.restoreAllMocks()
  }
})

it('lights the bars from where the picture is once the page turns the video', () => {
  // red on its first quarter, and shown a quarter clockwise in a box of its own shape: 101 by 180, in the middle
  const frame = Object.assign(document.createElement('canvas'), { width: 320, height: 180 })
  const ctx = frame.getContext('2d')!
  for (const [color, x, width] of [['red', 0, 80], ['blue', 80, 240]] as const) {
    ctx.fillStyle = color
    ctx.fillRect(x, 0, width, 180)
  }
  const host = document.createElement('div')
  host.style.cssText = 'position:relative;width:320px;height:180px;--mp-unit:10px'
  const video = document.createElement('video')
  const bars = document.createElement('canvas')
  for (const element of [video, bars]) element.style.cssText = 'position:absolute;inset:0;width:100%;height:100%'
  host.append(bars, video)
  document.body.append(host)
  softwareSurfaces.set(video, frame)
  const stop = subscribeAmbientVideo(video, bars, 'bars', 'edge', { blurUnits: 0, saturate: 1, brightness: 1 })
  try {
    video.style.transform = 'rotate(90deg) scale(0.5625)'
    pictures.set(video, { turn: 90, mirror: false, fill: false })
    video.dispatchEvent(new Event(pictureChange))
    // beside the picture, from its top down: red for the first 45 pixels
    const beside = [20, 70, 160].map((y) => {
      const at = bars.getContext('2d')!.getImageData(Math.round(bars.width / 16), Math.round(y / 180 * bars.height), 1, 1).data
      return at[0]! > at[2]! ? 'red' : 'blue'
    })
    expect(beside).toEqual(['red', 'blue', 'blue'])
  } finally {
    stop()
    softwareSurfaces.delete(video)
    host.remove()
  }
})

it('lights a paused video whose picture comes only after it has loaded, or has reached the place it was sent to', () => {
  const video = document.createElement('video')
  for (const [name, value] of [['readyState', 4], ['videoWidth', 320], ['videoHeight', 180]] as const) Object.defineProperty(video, name, { value })
  let show: VideoFrameRequestCallback | undefined
  video.requestVideoFrameCallback = (callback) => {
    show = callback
    return 1
  }
  video.cancelVideoFrameCallback = () => { show = undefined }
  let frame = document.createElement('canvas')
  const draw = CanvasRenderingContext2D.prototype.drawImage as (this: CanvasRenderingContext2D, ...args: unknown[]) => void
  vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage').mockImplementation(function (this: CanvasRenderingContext2D, ...[image, ...at]: unknown[]) {
    draw.call(this, image === video ? frame : image, ...at)
  })
  const present = (color: string) => {
    frame = picture(color)
    const callback = show
    show = undefined
    callback?.(performance.now(), {} as VideoFrameCallbackMetadata)
  }
  const glow = document.createElement('canvas')
  glow.style.cssText = 'width:320px;height:180px;--mp-unit:10px'
  document.body.append(glow)
  const stop = subscribeAmbientVideo(video, glow, 'glow', 'average', AMBIENT_BARS_FILTER_DEFAULT)
  try {
    const lit = () => { const [red, , blue] = pixel(glow); return red! > 150 ? 'red' : blue! > 150 ? 'blue' : 'dark' }
    // it had loaded before anyone asked for its light
    expect(lit()).toBe('dark')
    present('red')
    expect(lit()).toBe('red')
    video.dispatchEvent(new Event('seeked'))
    expect(lit()).toBe('red')
    present('blue')
    expect(lit()).toBe('blue')
    // the next film
    video.dispatchEvent(new Event('emptied'))
    expect(lit()).toBe('dark')
    video.dispatchEvent(new Event('loadeddata'))
    present('red')
    expect(lit()).toBe('red')
  } finally {
    stop()
    glow.remove()
    vi.restoreAllMocks()
  }
  expect(show).toBeUndefined()
})
