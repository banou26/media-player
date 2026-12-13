import { afterEach, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import type { VideoLayer } from '../../../src/lib'
import { MediaPlayer } from '../../../src/lib'
import { playerAssets } from '../../../src/asset-urls'
import { createPlaybackTap } from '../../../src/lib/audio/playback-tap'
import { softwareSurfaces } from '../../../src/lib/engine/video-surface'
import { VideoLayerCanvas } from '../../../src/lib/react/components/video-layer'
import { createFakeRemoteMedia } from './remote-media.fixture'

const source = async () => {
  const blob = await (await fetch('/test-video.mkv')).blob()
  expect(blob.size).toBeGreaterThan(0)
  return { size: blob.size, read: (offset: number, size: number) => blob.slice(offset, offset + size).arrayBuffer() }
}

afterEach(() => vi.restoreAllMocks())

it('gives the local layer remuxed bytes and a canvas over the video without intercepting clicks', async () => {
  const input = await source()
  const events: string[] = []
  const destroy = vi.fn()
  const layer: VideoLayer = ({ canvas, video }) => {
    expect(canvas.hidden).toBe(true)
    expect(canvas.previousElementSibling).toBe(video)
    canvas.hidden = false
    return { onOutput: (o) => events.push(o.type), destroy }
  }
  const r = await render(<MediaPlayer {...input} {...playerAssets} thumbnailsEnabled={false} readsDownload videoLayer={layer} />)
  await expect.poll(() => events.includes('fragment'), { timeout: 10_000 }).toBe(true)
  expect(events.slice(0, 3)).toEqual(['init', 'run', 'fragment'])
  const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-video-layer]')!
  expect(canvas.hidden).toBe(false)
  expect(getComputedStyle(canvas).pointerEvents).toBe('none')
  const video = canvas.previousElementSibling as HTMLVideoElement
  await expect.poll(() => video.readyState).toBeGreaterThanOrEqual(2)
  await r.rerender(<MediaPlayer {...input} {...playerAssets} thumbnailsEnabled={false} readsDownload />)
  expect(destroy).toHaveBeenCalledOnce()
  expect(document.querySelector('canvas[data-video-layer]')).toBeNull()
  expect(document.querySelector('video')).toBe(video)
  await r.unmount()
})

it('a throwing layer cannot interrupt a fragment append or leave a stale picture', async () => {
  const input = await source()
  const destroy = vi.fn()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const layer: VideoLayer = ({ canvas }) => {
    canvas.hidden = false
    return {
      onOutput: (o) => { if (o.type === 'fragment') throw new Error('lost renderer') },
      destroy,
    }
  }
  const r = await render(<MediaPlayer {...input} {...playerAssets} videoLayer={layer} />)
  await expect.poll(() => document.querySelector('video')?.readyState, { timeout: 10_000 }).toBeGreaterThanOrEqual(2)
  expect(document.querySelector<HTMLCanvasElement>('canvas[data-video-layer]')?.hidden).toBe(true)
  expect(destroy).toHaveBeenCalledOnce()
  expect(warn).toHaveBeenCalled()
  await r.unmount()
  expect(destroy).toHaveBeenCalledOnce()
})

it('an attachment during playback receives the stream header without reopening the video', async () => {
  const input = await source()
  const props = { ...input, ...playerAssets, thumbnailsEnabled: false, normalizeVolume: false }
  const r = await render(<MediaPlayer {...props} />)
  const video = document.querySelector('video')!
  await expect.poll(() => video.readyState, { timeout: 10_000 }).toBeGreaterThanOrEqual(2)
  const url = video.currentSrc
  const events: string[] = []
  const destroy = vi.fn()
  const layer: VideoLayer = () => ({ onOutput: (o) => events.push(o.type), destroy })
  await r.rerender(<MediaPlayer {...props} videoLayer={layer} />)
  expect(events.slice(0, 2)).toEqual(['init', 'run'])
  await r.rerender(<MediaPlayer {...props} videoLayer={layer} title="Another title" />)
  expect(events.filter((e) => e === 'init')).toHaveLength(1)
  expect(destroy).not.toHaveBeenCalled()
  expect(video.currentSrc).toBe(url)
  await r.unmount()
  expect(destroy).toHaveBeenCalledOnce()
})

it('creates no video layer by default and does not attach to remote media', async () => {
  const input = await source()
  const r = await render(<MediaPlayer {...input} {...playerAssets} />)
  expect(document.querySelector('canvas[data-video-layer]')).toBeNull()
  await r.unmount()
  const remote = createFakeRemoteMedia()
  const view = await render(<MediaPlayer media={remote} />)
  expect(document.querySelector('canvas[data-video-layer]')).toBeNull()
  await view.unmount()
})

it('leaves software playback to its own canvas and attaches only to remuxed video', async () => {
  const input = await source()
  const outputs: string[] = []
  const layer: VideoLayer = () => ({ onOutput: (o) => outputs.push(o.type), destroy: vi.fn() })
  const player = (mode: 'software' | 'passthrough') => (
    <MediaPlayer {...input} {...playerAssets} videoDecode={mode} thumbnailsEnabled={false} videoLayer={layer} />
  )
  const screen = await render(player('software'))
  const element = document.querySelector('video')!
  element.muted = true
  const surface = () => document.querySelector<HTMLCanvasElement>('canvas[data-software-video]')
  try {
    await expect.poll(() => surface()?.hidden, { timeout: 10_000 }).toBe(false)
    expect(document.querySelector('canvas[data-video-layer]')).toBeNull()
    expect(outputs).toEqual([])
    await screen.rerender(player('passthrough'))
    await expect.poll(() => outputs.includes('fragment'), { timeout: 10_000 }).toBe(true)
    expect(outputs.slice(0, 3)).toEqual(['init', 'run', 'fragment'])
    expect(document.querySelector('video')).toBe(element)
    expect(surface()).toBeNull()
    expect(document.querySelector('canvas[data-video-layer]')).not.toBeNull()
    await screen.rerender(player('software'))
    await expect.poll(() => surface()?.hidden, { timeout: 10_000 }).toBe(false)
    expect(document.querySelector('canvas[data-video-layer]')).toBeNull()
    expect(outputs.filter((t) => t === 'init')).toHaveLength(1)
    await element.play()
    await expect.poll(() => element.currentTime).toBeGreaterThan(0.1)
    expect(element.error).toBeNull()
  } finally {
    await screen.unmount()
  }
}, 35_000)

it('keeps audio-only fragments off the video layer after automatic software fallback', async () => {
  const blob = await (await fetch('/software-mpeg4.mkv')).blob()
  const read = (offset: number, size: number) => blob.slice(offset, offset + size).arrayBuffer()
  const onOutput = vi.fn()
  const layer: VideoLayer = () => ({ onOutput, destroy: vi.fn() })
  const screen = await render(
    <MediaPlayer {...playerAssets} read={read} size={blob.size} thumbnailsEnabled={false} videoLayer={layer} />,
  )
  try {
    await expect.poll(() => document.querySelector<HTMLCanvasElement>('canvas[data-software-video]')?.hidden,
      { timeout: 10_000 }).toBe(false)
    expect(document.querySelector('canvas[data-video-layer]')).toBeNull()
    expect(onOutput).not.toHaveBeenCalled()
  } finally {
    await screen.unmount()
  }
}, 15_000)

it('stops forwarding when the picture moves to software before the React update', async () => {
  const video = document.createElement('video')
  const tap = createPlaybackTap()
  const onOutput = vi.fn()
  const destroy = vi.fn()
  const screen = await render(<VideoLayerCanvas video={video} tap={tap} mount={() => ({ onOutput, destroy })} />)
  try {
    tap.push({ type: 'run', pts: 0, from: 0 })
    expect(onOutput).toHaveBeenCalledOnce()
    softwareSurfaces.set(video, document.createElement('canvas'))
    tap.push({ type: 'run', pts: 0, from: 1 })
    expect(destroy).toHaveBeenCalledOnce()
    expect(onOutput).toHaveBeenCalledOnce()
  } finally {
    softwareSurfaces.delete(video)
    await screen.unmount()
  }
  expect(destroy).toHaveBeenCalledOnce()
})

it('enables a named layer from Settings without restarting the video and remembers it for the next file', async () => {
  const input = await source()
  const events: string[] = []
  const destroy = vi.fn()
  const mount = vi.fn(() => ({ onOutput: (o: { type: string }) => events.push(o.type), destroy }))
  const option = { label: 'Cadence', preference: 'test.layer.cadence', available: true, mount }
  const player = <MediaPlayer {...input} {...playerAssets} thumbnailsEnabled={false} videoLayer={option} />
  localStorage.removeItem(option.preference)
  try {
    const view = await render(player)
    const video = document.querySelector('video')!
    await expect.poll(() => video.readyState).toBeGreaterThanOrEqual(2)
    expect(mount).not.toHaveBeenCalled()
    const src = video.currentSrc
    const button = () => document.querySelector<HTMLElement>('[role=switch][aria-label=Cadence]')!
    document.querySelector<HTMLElement>('.settings')!.click()
    await expect.poll(() => button()?.getAttribute('aria-checked')).toBe('false')
    button().click()
    await expect.poll(() => events.includes('fragment')).toBe(true)
    expect(events.slice(0, 3)).toEqual(['init', 'run', 'fragment'])
    expect(video.currentSrc).toBe(src)
    expect(button().getAttribute('aria-checked')).toBe('true')
    await view.unmount()
    expect(destroy).toHaveBeenCalledOnce()
    const second = await render(player)
    await expect.poll(() => mount.mock.calls.length).toBe(2)
    document.querySelector<HTMLElement>('.settings')!.click()
    await expect.poll(() => button()?.getAttribute('aria-checked')).toBe('true')
    button().click()
    await expect.poll(() => destroy.mock.calls.length).toBe(2)
    expect(document.querySelector('canvas[data-video-layer]')).toBeNull()
    expect(localStorage.getItem(option.preference)).toBe('off')
    await second.unmount()
  } finally {
    localStorage.removeItem(option.preference)
  }
})
