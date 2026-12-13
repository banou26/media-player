import { expect, it, vi } from 'vite-plus/test'

import { AMBIENT_BARS_FILTER_DEFAULT } from '../../../src/lib/ambient'
import { subscribeAmbientVideo } from '../../../src/lib/engine/ambient'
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
