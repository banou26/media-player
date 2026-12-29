import { page } from 'vite-plus/test/browser'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import type { PlayerSettings, VideoLayer } from '../../../src/lib'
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
  let codec: string | undefined
  const destroy = vi.fn()
  const layer: VideoLayer = ({ canvas, video }) => {
    expect(canvas.hidden).toBe(true)
    expect(canvas.previousElementSibling).toBe(video)
    canvas.hidden = false
    return {
      onOutput: (o) => {
        if (o.type === 'init') codec = o.videoCodec
        events.push(o.type)
      },
      destroy,
    }
  }
  const r = await render(<MediaPlayer {...input} {...playerAssets} thumbnailsEnabled={false} readsDownload videoLayer={layer} />)
  await expect.poll(() => events.includes('fragment'), { timeout: 10_000 }).toBe(true)
  expect(events.slice(0, 3)).toEqual(['init', 'run', 'fragment'])
  expect(codec).toBe('h264')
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
    const button = () => [...document.querySelectorAll<HTMLElement>('[role=switch]')].find((row) => row.textContent === 'Cadence')!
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

it('keeps the name of a layer that cannot run apart from the word for that in a narrow player', async () => {
  await page.viewport(360, 640)
  // the longest row, so the menu is as narrow as it lets it be
  const option = { label: 'Frameinterpolation', preference: 'test.layer.missing', available: false, settings: <p />, mount: () => ({ onOutput: () => {}, destroy: () => {} }) }
  const view = await render(<MediaPlayer {...await source()} {...playerAssets} thumbnailsEnabled={false} videoLayer={option} />)
  try {
    document.querySelector<HTMLElement>('.settings')!.click()
    const row = () => document.querySelector<HTMLElement>('.layer-switch')
    await expect.poll(() => row()?.textContent).toBe('FrameinterpolationUnavailable')
    const name = document.createRange()
    name.selectNode(row()!.firstChild!)
    expect(row()!.lastElementChild!.getBoundingClientRect().left - name.getBoundingClientRect().right).toBeGreaterThanOrEqual(12)
  } finally {
    await view.unmount()
    await page.viewport(1280, 720)
  }
})

it('keeps the choice with the settings of an app that keeps them, starting from what this browser remembered', async () => {
  const input = await source()
  const destroy = vi.fn()
  const mount = vi.fn(() => ({ onOutput: () => {}, destroy }))
  const option = { label: 'Cadence', preference: 'test.layer.kept', available: true, mount }
  const changes: PlayerSettings[] = []
  const player = (settings: PlayerSettings, videoLayer: typeof option | VideoLayer = option) => (
    <MediaPlayer
      {...input} {...playerAssets} thumbnailsEnabled={false} videoLayer={videoLayer}
      settings={settings} onSettingsChange={(change) => changes.push(change)}
    />
  )
  const layer = () => document.querySelector('canvas[data-video-layer]')
  // switched on in this browser before the app kept anything
  localStorage.setItem(option.preference, 'on')
  const view = await render(player({}))
  try {
    await expect.poll(() => mount.mock.calls.length).toBe(1)
    expect(changes).toEqual([])
    document.querySelector<HTMLElement>('.settings')!.click()
    const row = () => [...document.querySelectorAll<HTMLElement>('[role=switch]')].find((row) => row.textContent === 'Cadence')
    await expect.poll(() => row()?.getAttribute('aria-checked')).toBe('true')
    row()!.click()
    await expect.poll(layer).toBeNull()
    // reported once, and nothing more when it comes back, as often as the app renders
    await view.rerender(player({ videoLayer: null }))
    await view.rerender(player({ videoLayer: null }))
    expect(layer()).toBeNull()
    expect(changes).toEqual([{ videoLayer: null }])
    expect(localStorage.getItem(option.preference)).toBe('on')
    // chosen on another device, and switched off there
    await view.rerender(player({ videoLayer: option.preference }))
    await expect.poll(layer).not.toBeNull()
    await view.rerender(player({ videoLayer: null }))
    await expect.poll(layer).toBeNull()
    expect(changes).toHaveLength(1)
    // a layer without a name has no switch, so no choice turns it off
    await view.rerender(player({ videoLayer: null }, mount))
    await expect.poll(layer).not.toBeNull()
    expect(row()).toBeUndefined()
  } finally {
    await view.unmount()
    localStorage.removeItem(option.preference)
  }
})

it('remembers none as none, whichever layers were on in this browser before', async () => {
  const input = await source()
  const option = { label: 'Cadence', preference: 'test.layer.none', available: true, mount: () => ({ onOutput: () => {}, destroy: () => {} }) }
  const keys = [option.preference, 'media-player.anime4k']
  for (const key of keys) localStorage.setItem(key, 'on')
  const view = await render(<MediaPlayer {...input} {...playerAssets} thumbnailsEnabled={false} videoLayer={option} />)
  try {
    document.querySelector<HTMLElement>('.settings')!.click()
    const row = () => [...document.querySelectorAll<HTMLElement>('[role=switch]')].find((row) => row.textContent === 'Cadence')
    await expect.poll(() => row()?.getAttribute('aria-checked')).toBe('true')
    row()!.click()
    await expect.poll(() => row()?.getAttribute('aria-checked')).toBe('false')
    expect(keys.map((key) => localStorage.getItem(key))).toEqual(['off', 'off'])
  } finally {
    await view.unmount()
    for (const key of keys) localStorage.removeItem(key)
  }
})

it.each([
  ['the layer needs, over what the app asks for', 40, 45, 45],
  ['the app asks for, over what the layer needs', 45, 40, 45],
  ['it does by itself, over what the layer needs', undefined, 10, 30],
])('loads as far ahead as %s', async (_, asked, needed, seconds) => {
  const blob = await (await fetch('/step-tone.mkv')).blob()
  const layer: VideoLayer = () => ({ loadAhead: needed, onOutput: () => {}, destroy: () => {} })
  const view = await render(
    <MediaPlayer
      {...playerAssets} read={(offset, size) => blob.slice(offset, offset + size).arrayBuffer()} size={blob.size}
      bufferSize={32_768} thumbnailsEnabled={false} normalizeVolume={false} loadAhead={asked} videoLayer={layer}
    />,
  )
  try {
    const loaded = () => { const { buffered } = document.querySelector('video')!; return buffered.length && buffered.end(0) }
    await expect.poll(loaded, { timeout: 30_000 }).toBeGreaterThanOrEqual(seconds)
    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect(loaded()).toBeLessThan(seconds + 5)
  } finally { await view.unmount() }
}, 60_000)

it('forwards bufferedEnd and buffered-end through VideoLayerCanvas and MediaPlayer only when layer opts in', async () => {
  const video = document.createElement('video')
  const tap = createPlaybackTap(64)
  const optedOut: string[] = []
  const optedIn: string[] = []
  tap.push({ type: 'init', data: new ArrayBuffer(8), audioMimeType: 'mp4a.40.2', audioStreamIndex: 1 })
  tap.push({ type: 'run', pts: 0, from: 0, bufferedEnd: { from: 40.5, to: 58.5 } })
  tap.push({ type: 'fragment', data: new ArrayBuffer(4) })
  tap.push({ type: 'buffered-end', from: 40.5, to: 58.5 })

  const plainScreen = await render(
    <VideoLayerCanvas video={video} tap={tap} mount={() => ({
      onOutput: (o) => optedOut.push(o.type + (o.type === 'run' && o.bufferedEnd ? ':tail' : '')),
      destroy: vi.fn(),
    })} />,
  )
  await plainScreen.unmount()
  expect(optedOut).toEqual(['init', 'run', 'fragment'])

  const optedScreen = await render(
    <VideoLayerCanvas video={video} tap={tap} mount={() => ({
      bufferedEnd: true,
      onOutput: (o) => optedIn.push(o.type + (o.type === 'run' && o.bufferedEnd ? ':tail' : '')),
      destroy: vi.fn(),
    })} />,
  )
  await optedScreen.unmount()
  expect(optedIn).toEqual(['init', 'run:tail', 'fragment', 'buffered-end'])

  const blob = await (await fetch('/step-tone.mkv')).blob()
  const read = (offset: number, size: number) => blob.slice(offset, offset + size).arrayBuffer()
  const liveOutputs: Array<string> = []
  let seekTargetEnd = 0
  const layer: VideoLayer = () => ({
    bufferedEnd: true,
    onOutput: (o) => {
      if (o.type === 'run') liveOutputs.push(o.bufferedEnd ? `run:${o.bufferedEnd.from.toFixed(1)}-${o.bufferedEnd.to.toFixed(1)}` : 'run')
      else if (o.type === 'buffered-end') liveOutputs.push(`buffered-end:${o.from.toFixed(1)}-${o.to.toFixed(1)}`)
      else if (o.type === 'end') seekTargetEnd++
    },
    destroy: vi.fn(),
  })
  const view = await render(
    <MediaPlayer {...playerAssets} read={read} size={blob.size} bufferSize={32_768} thumbnailsEnabled={false} videoLayer={layer} />,
  )
  try {
    const playerVideo = document.querySelector('video')!
    await expect.poll(() => playerVideo.readyState, { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
    playerVideo.currentTime = 45
    await expect.poll(() => {
      return playerVideo.buffered.length === 1 && playerVideo.buffered.start(0) >= 40 && playerVideo.buffered.end(0) >= 59.5 && seekTargetEnd > 0
    }, { timeout: 15_000 }).toBe(true)

    liveOutputs.length = 0
    playerVideo.currentTime = 0.5
    await expect.poll(() => {
      return [...Array(playerVideo.buffered.length)].some((_, i) => playerVideo.buffered.start(i) <= 0.5 && playerVideo.buffered.end(i) >= 30)
    }, { timeout: 15_000 }).toBe(true)
    playerVideo.currentTime = 16
    await expect.poll(() => liveOutputs.some((entry) => entry.startsWith('buffered-end:')), { timeout: 20_000 }).toBe(true)
    expect(liveOutputs[0]).toMatch(/^run:\d+\.\d-\d+\.\d$/)
    expect(liveOutputs.at(-1)).toBe(liveOutputs[0]!.replace(/^run:/, 'buffered-end:'))
  } finally {
    await view.unmount()
  }
}, 45_000)
