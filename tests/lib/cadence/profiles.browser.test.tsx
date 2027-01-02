import type { PlayerSettings, VideoLayer } from '../../../src/lib'

import { useCallback, useRef } from 'react'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import { useCadence } from '../../../src/lib/cadence'
import { MediaPlayer } from '../../../src/lib'
import { playerAssets } from '../../../src/asset-urls'
import { preference } from '../../../src/lib/cadence/preferences'
import { LabelsProvider } from '../../../src/lib/react/labels'

type Decision = { start: number, end: number, converted: boolean, reason: string, independentPercent?: number }

const mocks = vi.hoisted(() => {
  const stopAnime = vi.fn()
  const stopOther = vi.fn()
  const outputAnime = vi.fn()
  const mode = vi.fn()
  const setPictureRate = vi.fn((rate: number) => { state.pictureRate = rate })
  const setMotionBlur = vi.fn()
  const setBufferMs = vi.fn((ms: number) => { state.bufferMs = ms })
  const defaultDecisions: Decision[] = [
    { start: 0, end: 15, converted: false, reason: '2.18% independent motion' },
    { start: 15, end: 18, converted: true, reason: 'moved' },
  ]
  const state = { decisions: defaultDecisions, bufferMs: 300, motion: true, pictureRate: 60, effectivePictureRate: 60 }
  const anime = vi.fn((options?: { bufferMs?: number, pictureRate?: number, motionBlur?: string }) => {
    state.bufferMs = options?.bufferMs ?? 300
    state.pictureRate = options?.pictureRate ?? 60
    return {
      onOutput: outputAnime,
      destroy: stopAnime,
      setMode: mode,
      setBufferMs,
      setPictureRate: state.motion ? setPictureRate : undefined,
      setMotionBlur: state.motion ? setMotionBlur : undefined,
      stats: () => ({
        bufferMs: state.bufferMs, pictureRate: state.pictureRate, effectivePictureRate: state.effectivePictureRate,
      }),
      decisions: () => state.decisions,
    }
  })
  const other = vi.fn(() => ({ onOutput: vi.fn(), destroy: stopOther }))
  return { anime, other, stopAnime, stopOther, outputAnime, mode, setBufferMs, setPictureRate, setMotionBlur, state, defaultDecisions }
})
vi.mock('@banou/cadence', () => ({
  attachCadence: mocks.anime,
  CADENCE_BUFFER_MS: { min: 100, default: 300, max: 1000 },
  CADENCE_PICTURE_RATES: [30, 36, 40, 48, 60, 120],
  CADENCE_MOTION_BLURS: ['off', 'light', 'sphinx30'],
}))
vi.mock('../../../src/lib/flyhigh', () => ({ attachFlyHigh: mocks.other }))

const assets = {
  workerUrl: '/worker.js',
  flyHigh: { wasmUrl: '/module.wasm', graphUrl: '/graph', weightsUrl: '/weights', manifestUrl: '/manifest' },
}
// Both renderers are mocks. Firefox on Linux can run these controls without exposing WebGPU.
const useMockLayer = (...args: Parameters<typeof useCadence>) => ({ ...useCadence(...args), available: true })
const input = async () => {
  const blob = await (await fetch('/test-video.mkv')).blob()
  return { size: blob.size, read: (pos: number, len: number) => blob.slice(pos, pos + len).arrayBuffer() }
}
const Player = ({
  anime,
  source,
  onMount,
}: {
  anime?: boolean
  source: Awaited<ReturnType<typeof input>>
  onMount?: (instance: ReturnType<VideoLayer>, isAnime: boolean) => void
}) => {
  const layer = useMockLayer(assets, anime)
  const mountRef = useRef(layer.mount)
  const rendererRef = useRef(layer.renderer)
  const onMountRef = useRef(onMount)
  mountRef.current = layer.mount
  rendererRef.current = layer.renderer
  onMountRef.current = onMount
  // Preserve layer.mount's referential stability across settings edits just like real MediaPlayer callers.
  const stableMount = useCallback<VideoLayer>((surface) => {
    const instance = mountRef.current(surface)
    onMountRef.current?.(instance, rendererRef.current === 'cadence')
    return instance
  }, [layer.mount])
  const wrapped = onMount ? { ...layer, mount: stableMount } : layer
  return <MediaPlayer {...source} {...playerAssets} thumbnailsEnabled={false} readsDownload videoLayer={wrapped} />
}

const get = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const control = (name: string) => get<HTMLSelectElement>(`.cadence select[aria-label="${name}"]`)
const choose = (name: string, value: string) => {
  const select = control(name)
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}
const click = async (selector: string) => {
  await expect.poll(() => !!get(selector)).toBe(true)
  get(selector).click()
}
const clear = () => {
  localStorage.removeItem(preference)
  localStorage.removeItem(preference + '.settings')
}
const setInput = (el: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
afterEach(() => {
  mocks.state.decisions = mocks.defaultDecisions
  mocks.state.bufferMs = 300
  mocks.state.motion = true
  mocks.state.effectivePictureRate = 60
  clear()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

const Settings = () => {
  const layer = useCadence({ workerUrl: assets.workerUrl }, false)
  return <div data-renderer={layer.renderer}>{layer.settings}</div>
}

it('offers only Cadence when the host supplies no FlyHigh assets', async () => {
  clear()
  const view = await render(<Settings />)
  try {
    expect(view.container.querySelector('[data-renderer=cadence]')).toBeTruthy()
    expect(view.container.querySelector('select[aria-label=Interpolation]')).toBeTruthy()
    expect(view.container.querySelector('[aria-label=Anime]')).toBeNull()
    expect(view.container.textContent).not.toContain('FlyHigh')
  } finally { await view.unmount() }
})

it('lets the viewer choose frame rate and motion blur before enabling Cadence', async () => {
  clear()
  const key = preference + '.settings'
  localStorage.setItem(key, JSON.stringify({ preset: 'custom', checks: { edgeDepth: 9 }, bufferMs: 500 }))
  const view = await render(<Settings />)
  try {
    const rate = control('Frame rate')
    const blur = control('Motion blur')
    expect([...rate.options].map(o => o.text)).toEqual(['30 fps', '36 fps', '40 fps', '48 fps', '60 fps', '120 fps'])
    expect([...blur.options].map(o => o.text)).toEqual(['Off', 'Light', 'Sphinx 30 ms'])
    expect([rate.value, blur.value]).toEqual(['60', 'off'])
    choose('Frame rate', '120')
    await click('.cadence button.disclosure')
    const estimate = () => get('[data-cadence-buffer-estimate]')?.textContent
    await expect.poll(estimate).toBe('About 60 frames ahead at 120 fps · 475 MiB at 1080p (1×)')
    choose('Motion blur', 'sphinx30')
    const saved = () => JSON.parse(localStorage.getItem(key)!)
    await expect.poll(saved).toEqual({
      preset: 'custom', checks: { edgeDepth: 9 }, bufferMs: 500, pictureRate: 120, motionBlur: 'sphinx30',
    })
    await click('.cadence button.reset')
    await expect.poll(() => control('Interpolation').value).toBe('auto')
    await click('[data-cadence-buffer-reset]')
    await expect.poll(estimate).toBe('About 36 frames ahead at 120 fps · 285 MiB at 1080p (1×)')
    expect(saved()).toEqual({ preset: 'auto', checks: {}, pictureRate: 120, motionBlur: 'sphinx30' })
    choose('Frame rate', '60')
    await expect.poll(saved).toEqual({ preset: 'auto', checks: {}, motionBlur: 'sphinx30' })
    choose('Motion blur', 'off')
    await expect.poll(saved).toEqual({ preset: 'auto', checks: {} })
    expect(mocks.anime).not.toHaveBeenCalled()
  } finally { await view.unmount() }
})

it('translates the motion controls without translating the saved choices', async () => {
  clear()
  const view = await render(<LabelsProvider language="fr"><Settings /></LabelsProvider>)
  try {
    await expect.poll(() => control('Flou de mouvement')?.options[1]?.text).toBe('Léger')
    expect(control('Fréquence d’images').value).toBe('60')
    choose('Flou de mouvement', 'light')
    await expect.poll(() => JSON.parse(localStorage.getItem(preference + '.settings')!).motionBlur).toBe('light')
    await view.rerender(<LabelsProvider language="ja"><Settings /></LabelsProvider>)
    await expect.poll(() => control('モーションブラー')?.value).toBe('light')
    expect(control('フレームレート').value).toBe('60')
  } finally { await view.unmount() }
})

it('hides the controls for an attached renderer without live motion settings', async () => {
  clear()
  mocks.state.motion = false
  localStorage.setItem(preference + '.settings', JSON.stringify({ pictureRate: 120, motionBlur: 'light' }))
  const source = await input()
  const view = await render(<Player anime source={source} />)
  try {
    await click('.settings')
    await click('[role=switch][aria-label=Cadence]')
    await expect.poll(() => mocks.anime.mock.calls.length).toBe(1)
    await click('.layer-open')
    await click('.cadence button.disclosure')
    expect(control('Interpolation').value).toBe('auto')
    expect(control('Frame rate')).toBeNull()
    expect(control('Motion blur')).toBeNull()
    expect(get('[data-cadence-buffer-estimate]').textContent).toContain('18 frames ahead at 60 fps')
  } finally { await view.unmount() }
})

it('shows a different active rate without replacing the requested rate', async () => {
  clear()
  const source = await input()
  const view = await render(<Player anime source={source} />)
  try {
    await click('.settings')
    await click('[role=switch][aria-label=Cadence]')
    await click('.layer-open')
    await expect.poll(() => !!control('Frame rate')).toBe(true)
    const status = () => get('output.note')?.textContent
    get('[data-video-layer]').hidden = false
    await expect.poll(status).toBe('Cadence on screen')
    choose('Frame rate', '120')
    await expect.poll(status).toBe('Cadence on screen · 60 fps')
    expect(control('Frame rate').value).toBe('120')
    mocks.state.effectivePictureRate = 120
    await expect.poll(status).toBe('Cadence on screen')
    expect(JSON.parse(localStorage.getItem(preference + '.settings')!).pictureRate).toBe(120)
  } finally { await view.unmount() }
})

it('updates only the requested motion control on the same running renderer, including host changes', async () => {
  clear()
  const source = await input()
  const changes: PlayerSettings[] = []
  const hostProfile = { preset: 'custom', checks: { edgeDepth: 8 }, pictureRate: 36, motionBlur: 'light' }
  const Kept = ({ profile }: { profile?: PlayerSettings['cadence'] }) => {
    const kept = {
      settings: { videoLayer: preference, cadence: profile },
      onSettingsChange: (change: PlayerSettings) => changes.push(change),
    }
    const layer = useMockLayer(assets, true, kept)
    return <MediaPlayer {...source} {...playerAssets} {...kept} thumbnailsEnabled={false} readsDownload videoLayer={layer} />
  }
  const view = await render(<Kept profile={hostProfile} />)
  try {
    await expect.poll(() => mocks.anime.mock.calls.length, { timeout: 10_000 }).toBe(1)
    expect(mocks.anime).toHaveBeenCalledWith(expect.objectContaining({ pictureRate: 36, motionBlur: 'light' }))
    const video = get<HTMLVideoElement>('video')
    const canvas = get('[data-video-layer]')
    const src = video.currentSrc
    await click('.settings')
    await click('.layer-open')
    await expect.poll(() => control('Frame rate')?.value).toBe('36')
    expect(control('Motion blur').value).toBe('light')
    choose('Frame rate', '48')
    await expect.poll(() => mocks.setPictureRate.mock.calls).toEqual([[48]])
    expect(mocks.setMotionBlur).not.toHaveBeenCalled()
    choose('Motion blur', 'sphinx30')
    await expect.poll(() => mocks.setMotionBlur.mock.calls).toEqual([['sphinx30']])
    expect(changes).toEqual([
      { cadence: { ...hostProfile, pictureRate: 48 } },
      { cadence: { ...hostProfile, pictureRate: 48, motionBlur: 'sphinx30' } },
    ])
    expect(localStorage.getItem(preference + '.settings')).toBeNull()
    await view.rerender(<Kept profile={JSON.parse(JSON.stringify(changes[1]!.cadence))} />)
    expect(mocks.setPictureRate).toHaveBeenCalledOnce()
    expect(mocks.setMotionBlur).toHaveBeenCalledOnce()
    await view.rerender(<Kept profile={{ ...hostProfile, pictureRate: 40, motionBlur: 'sphinx30' }} />)
    await expect.poll(() => mocks.setPictureRate.mock.calls).toEqual([[48], [40]])
    expect(mocks.setMotionBlur).toHaveBeenCalledOnce()
    expect(mocks.mode).not.toHaveBeenCalled()
    expect(mocks.setBufferMs).not.toHaveBeenCalled()
    await view.rerender(<Kept />)
    await expect.poll(() => control('Frame rate').value).toBe('60')
    expect(control('Motion blur').value).toBe('off')
    expect(mocks.setPictureRate.mock.lastCall).toEqual([60])
    expect(mocks.setMotionBlur.mock.lastCall).toEqual(['off'])
    expect(changes).toHaveLength(2)
    expect(mocks.anime).toHaveBeenCalledOnce()
    expect(mocks.stopAnime).not.toHaveBeenCalled()
    expect(get('[data-video-layer]')).toBe(canvas)
    expect(get('video')).toBe(video)
    expect(video.currentSrc).toBe(src)
    expect(video.playbackRate).toBe(1)
  } finally { await view.unmount() }
}, 20_000)

it('shows only Fast checks and limits, ignores stale reference-only keeps, and clears them on reset', async () => {
  clear()
  const key = preference + '.settings'
  localStorage.setItem(key, JSON.stringify({
    preset: 'custom',
    checks: {
      shotErrorPercent: 3,
      edge: 'keep',
      stuck: 'keep',
      torn: 'keep',
      edgeDepth: 8,
      reversedPercent: 5,
      dragEverywhere: false,
    },
  }))
  const view = await render(<Settings />)
  try {
    const saved = () => JSON.parse(localStorage.getItem(key)!).checks
    const shotError = () => get<HTMLInputElement>('input[aria-label="Shot error"]')
    const checkSelects = () => [...document.querySelectorAll('.cadence select[aria-label]')]
      .map((el) => el.getAttribute('aria-label'))
      .filter((label) => !['Interpolation', 'Frame rate', 'Motion blur'].includes(label ?? ''))
    const numericInputs = () => [...document.querySelectorAll('.cadence input[type="number"][aria-label]')]
      .map((el) => el.getAttribute('aria-label'))
    const labelText = () => [...document.querySelectorAll('.cadence label')].map((el) => el.textContent ?? '')

    expect(checkSelects()).toEqual(['Unsupported pixels', 'Shifted drawings', 'Reversed motion'])
    expect(numericInputs()).toEqual(['Frame error', 'Shot error', 'Independent motion', 'Held frames limit'])
    expect(labelText().some((text) => text.startsWith('Fall back to original shot'))).toBe(true)
    for (const removed of [
      'Exposed edges', 'Stuck details', 'Torn outlines', 'Reversed motion limit', 'Edge depth', 'Check every reversal',
    ]) {
      expect(get(`[aria-label="${removed}"]`)).toBeNull()
      expect(labelText().some((text) => text.startsWith(removed))).toBe(false)
    }

    expect(get('.cadence')?.textContent).not.toContain('Keeping flagged frames can show artifacts.')
    expect(get<HTMLInputElement>('input[aria-label="Frame error"]').disabled).toBe(false)
    const unsupported = get<HTMLSelectElement>('select[aria-label="Unsupported pixels"]')
    unsupported.value = 'keep'
    unsupported.dispatchEvent(new Event('change', { bubbles: true }))
    await expect.poll(() => get('.cadence')?.textContent).toContain('Keeping flagged frames can show artifacts.')
    expect(get<HTMLInputElement>('input[aria-label="Frame error"]').disabled).toBe(true)

    expect(shotError().value).toBe('3')
    setInput(shotError(), '')
    await expect.poll(saved).not.toHaveProperty('shotErrorPercent')
    expect(shotError().value).toBe('')
    expect(shotError().placeholder).toBe('1')

    setInput(shotError(), '4')
    await expect.poll(saved).toHaveProperty('shotErrorPercent', 4)
    await click('.cadence button.reset')
    const select = get<HTMLSelectElement>('select[aria-label=Interpolation]')
    await expect.poll(() => select.value).toBe('auto')
    expect(saved()).toEqual({})
    select.value = 'custom'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await expect.poll(() => shotError()?.value).toBe('')
    expect(shotError().placeholder).toBe('1')
    expect(saved()).toEqual({})
  } finally { await view.unmount() }
})

it('shows HEVC advice only after a skipped interval and remembers it for that file', async () => {
  clear()
  const video = document.createElement('video')
  const canvas = document.createElement('canvas')
  let layer: ReturnType<typeof useCadence>
  const Menu = ({ open }: { open: boolean }) => {
    layer = useCadence({ workerUrl: assets.workerUrl })
    return open ? <>{layer.settings}</> : null
  }
  const view = await render(<Menu open={false} />)
  const advice = () => view.container.textContent!.includes('Switching to an H.264 version works better.')
  const skip = { start: 4, end: 12, converted: false, reason: 'skipped to keep up' }
  const file = (videoCodec: string) => ({
    type: 'init' as const, videoCodec, data: new ArrayBuffer(4), audioMimeType: 'mp4a.40.2', audioStreamIndex: 0,
  })
  const hevc = file('hevc')
  let instance = layer!.mount({ video, canvas })
  try {
    mocks.state.decisions = [skip]
    instance.onOutput(file('h264'))
    video.dispatchEvent(new Event('timeupdate'))
    await view.rerender(<Menu open />)
    expect(advice()).toBe(false)
    await view.rerender(<Menu open={false} />)

    mocks.state.decisions = [{ ...skip, converted: true }, { ...skip, reason: 'not enough time' }]
    instance.onOutput(hevc)
    video.dispatchEvent(new Event('timeupdate'))
    await view.rerender(<Menu open />)
    expect(advice()).toBe(false)
    await view.rerender(<Menu open={false} />)
    mocks.state.decisions = [skip]
    video.dispatchEvent(new Event('timeupdate'))
    mocks.state.decisions = []
    instance.onOutput({ type: 'run', pts: 0, from: 15 })
    await view.rerender(<Menu open />)
    await expect.poll(advice).toBe(true)
    expect(get('.timeline-bar').previousElementSibling?.textContent).toContain('HEVC')

    await view.rerender(<Menu open={false} />)
    instance.destroy()
    instance = layer!.mount({ video, canvas })
    instance.onOutput(hevc)
    await view.rerender(<Menu open />)
    expect(advice()).toBe(true)
    instance.onOutput(file('hevc'))
    await expect.poll(advice).toBe(false)
    mocks.state.decisions = [skip]
    await expect.poll(advice).toBe(true)
    instance.onOutput(file('h264'))
    await expect.poll(advice).toBe(false)
  } finally {
    instance.destroy()
    await view.unmount()
  }
})

it('switches profiles without restarting, restores the live hint and adjusts checks on the same worker', async () => {
  clear()
  const source = await input()
  const view = await render(<Player anime={false} source={source} />)
  try {
    const video = get<HTMLVideoElement>('video')
    await expect.poll(() => video.readyState, { timeout: 10000 }).toBeGreaterThanOrEqual(2)
    const url = video.currentSrc
    expect(mocks.other).not.toHaveBeenCalled()
    await click('.settings')
    await click('[role=switch][aria-label=Cadence]')
    await expect.poll(() => mocks.other.mock.calls.length).toBe(1)
    const first = get('[data-video-layer]')
    await click('.layer-open')
    const toggle = '[role=switch][aria-label=Anime]'
    await expect.poll(() => get(toggle)?.getAttribute('aria-checked')).toBe('false')
    const info = get('[aria-label="About Anime"]')
    info.focus()
    await expect.poll(() => get('[role=tooltip]:not([hidden])')?.textContent).toContain('FlyHigh')
    info.blur()
    await click(toggle)
    await expect.poll(() => mocks.anime.mock.calls.length).toBe(1)
    expect(first.isConnected).toBe(false)
    expect(mocks.stopOther).toHaveBeenCalledOnce()
    await expect.poll(() => get('output.note')?.textContent).toContain('2.18%')
    const select = get<HTMLSelectElement>('select[aria-label=Interpolation]')
    select.value = 'custom'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await expect.poll(() => !!control('Reversed motion')).toBe(true)
    expect(get('.cadence')?.textContent).toContain('Higher limits can move drawings that should stay still.')
    expect(get('.cadence')?.textContent).not.toContain('Applies to new scans')
    const labels = [...document.querySelectorAll('.cadence label')]
    expect(labels.some((label) => label.textContent?.startsWith('Check every reversal'))).toBe(false)
    const fallback = labels.find((label) => label.textContent?.startsWith('Fall back to original shot'))
    expect(fallback?.querySelector('input')?.checked).toBe(true)
    for (const label of ['Frame error', 'Shot error', 'Independent motion']) {
      const el = get<HTMLInputElement>('input[aria-label="' + label + '"]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, '3')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      await expect.poll(() => JSON.parse(localStorage.getItem(preference + '.settings')!).checks).toHaveProperty(
        label === 'Frame error' ? 'frameErrorPercent' : label === 'Shot error' ? 'shotErrorPercent' : 'independentPercent', 3)
    }
    expect(mocks.mode).toHaveBeenLastCalledWith({ frameErrorPercent: 3, shotErrorPercent: 3, independentPercent: 3 })
    expect(mocks.anime).toHaveBeenCalledOnce()
    await view.rerender(<Player source={source} anime />)
    await view.rerender(<Player source={source} anime={false} />)
    expect(mocks.stopAnime).not.toHaveBeenCalled()
    await click('.cadence .reset')
    await expect.poll(() => mocks.other.mock.calls.length).toBe(2)
    expect(mocks.stopAnime).toHaveBeenCalledOnce()
    await view.rerender(<Player source={source} anime />)
    await expect.poll(() => mocks.anime.mock.calls.length).toBe(2)
    expect(get('video')).toBe(video)
    expect(video.currentSrc).toBe(url)
    expect(video.error).toBeNull()
  } finally { await view.unmount() }
  expect(mocks.stopAnime).toHaveBeenCalledTimes(2)
  expect(mocks.stopOther).toHaveBeenCalledTimes(2)
}, 20000)

it('keeps the profile with the settings of an app that keeps them, and goes on when it comes back', async () => {
  clear()
  localStorage.setItem(preference + '.settings', JSON.stringify({ preset: 'strict', checks: {} }))
  const source = await input()
  const changes: PlayerSettings[] = []
  const Kept = ({ settings }: { settings: PlayerSettings }) => {
    const kept = { settings, onSettingsChange: (change: PlayerSettings) => changes.push(change) }
    const layer = useMockLayer(assets, true, kept)
    return <MediaPlayer {...source} {...playerAssets} {...kept} thumbnailsEnabled={false} readsDownload videoLayer={layer} />
  }
  const view = await render(<Kept settings={{ videoLayer: preference }} />)
  try {
    // what this browser had is where it starts
    await expect.poll(() => mocks.anime.mock.calls.length, { timeout: 10_000 }).toBe(1)
    expect(mocks.anime).toHaveBeenCalledWith(expect.objectContaining({ mode: 'strict' }))
    await click('.settings')
    await click('.layer-open')
    await expect.poll(() => !!get('select[aria-label=Interpolation]')).toBe(true)
    const select = get<HTMLSelectElement>('select[aria-label=Interpolation]')
    select.value = 'custom'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await expect.poll(() => mocks.mode.mock.lastCall).toEqual([{}])
    expect(changes).toEqual([{ cadence: { preset: 'custom', checks: {} } }])
    expect(JSON.parse(localStorage.getItem(preference + '.settings')!).preset).toBe('strict')

    // it comes back as another object each time, and the analysis goes on
    const settled = mocks.mode.mock.calls.length
    const back = () => JSON.parse(JSON.stringify({ videoLayer: preference, ...changes[0] })) as PlayerSettings
    await view.rerender(<Kept settings={back()} />)
    await view.rerender(<Kept settings={back()} />)
    expect(mocks.mode.mock.calls.length).toBe(settled)
    // chosen on another device
    await view.rerender(<Kept settings={{ ...back(), cadence: { preset: 'original' } }} />)
    await expect.poll(() => mocks.mode.mock.lastCall).toEqual(['original'])
    expect(changes).toHaveLength(1)
    expect(mocks.anime).toHaveBeenCalledOnce()
    expect(mocks.stopAnime).not.toHaveBeenCalled()
  } finally { await view.unmount() }
}, 20_000)

it('selects Keep interpolation with a per-title Anime hint, clarifies the warning, and opts Cadence into bufferedEnd and a minute ahead', async () => {
  clear()
  const mounted: { instance: ReturnType<VideoLayer>, isAnime: boolean }[] = []
  const source = await input()
  const view = await render(
    <Player anime source={source} onMount={(instance, isAnime) => mounted.push({ instance, isAnime })} />,
  )
  try {
    const video = get<HTMLVideoElement>('video')
    await expect.poll(() => video.readyState, { timeout: 10000 }).toBeGreaterThanOrEqual(2)
    await click('.settings')
    await click('[role=switch][aria-label=Cadence]')
    await expect.poll(() => mocks.anime.mock.calls.length).toBe(1)
    expect(mocks.anime).toHaveBeenCalledWith(expect.objectContaining({ mode: 'auto' }))
    expect(mocks.other).not.toHaveBeenCalled()
    const cadenceMount = mounted.at(-1)!
    expect(cadenceMount.isAnime).toBe(true)
    expect(cadenceMount.instance).toMatchObject({ bufferedEnd: true, loadAhead: 60 })

    const bufferedEndEvent = { type: 'buffered-end' as const, from: 40, to: 58 }
    if (cadenceMount.instance.bufferedEnd) cadenceMount.instance.onOutput(bufferedEndEvent)
    expect(mocks.outputAnime).toHaveBeenCalledWith(bufferedEndEvent)

    await click('.layer-open')
    await expect.poll(() => get('[role=switch][aria-label=Anime]')?.getAttribute('aria-checked')).toBe('true')
    expect(get('.cadence')?.textContent).toContain('Automatic')

    const select = get<HTMLSelectElement>('select[aria-label=Interpolation]')
    select.value = 'keep'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await expect.poll(() => get('.cadence .warn')?.textContent).toContain('independent drawings')
    expect(get('.cadence .warn')?.textContent).toContain('artifacts')
    expect(mocks.mode).toHaveBeenCalledWith('keep')
    expect(mocks.anime).toHaveBeenCalledOnce()
    expect(mocks.stopAnime).not.toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem(preference + '.settings')!)).toEqual({ preset: 'keep', checks: {} })

    await view.rerender(
      <Player anime={false} source={source} onMount={(instance, isAnime) => mounted.push({ instance, isAnime })} />,
    )
    await expect.poll(() => mocks.other.mock.calls.length).toBe(1)
    expect(mocks.stopAnime).toHaveBeenCalledOnce()
    expect(mounted.at(-1)?.isAnime).toBe(false)
    expect(mounted.at(-1)?.instance.bufferedEnd).not.toBe(true)

    await view.rerender(
      <Player anime source={source} onMount={(instance, isAnime) => mounted.push({ instance, isAnime })} />,
    )
    await expect.poll(() => mocks.anime.mock.calls.length).toBe(2)
    expect(mocks.anime).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'keep' }))
  } finally { await view.unmount() }
}, 20000)

it('renders scene timeline only for Cadence with distinct colors, Now playhead, and blank unchecked ranges', async () => {
  clear()
  mocks.state.decisions = [
    { start: 0, end: 6, converted: true, reason: 'moved' },
    { start: 6, end: 13, converted: false, reason: '2.18% independent motion' },
    { start: 13, end: 19, converted: true, reason: 'moved' },
  ]
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  const source = await input()
  const view = await render(<Player anime source={source} />, { container })
  try {
    const video = get<HTMLVideoElement>('video')
    await expect.poll(() => video.readyState, { timeout: 10000 }).toBeGreaterThanOrEqual(2)
    await click('.settings')
    await click('[role=switch][aria-label=Cadence]')
    await click('.layer-open')

    await expect.poll(() => document.querySelectorAll('.cadence [data-scene]').length).toBe(3)
    const bar = get('.cadence .timeline-bar')
    const barRect = bar.getBoundingClientRect()
    const scenes = [...bar.querySelectorAll<HTMLElement>('[data-scene]')]
    expect(scenes.map((el) => el.dataset.scene)).toEqual(['interpolated', 'original', 'interpolated'])
    expect(getComputedStyle(scenes[0]!).backgroundColor).not.toBe(getComputedStyle(scenes[1]!).backgroundColor)

    const nowMarker = bar.querySelector<HTMLElement>('.timeline-now') ?? bar
    expect(nowMarker).toBeTruthy()
    expect(scenes[2]!.getBoundingClientRect().right).toBeLessThan(barRect.right - 20)
    expect(get('.cadence .timeline-scale')?.textContent).toContain('Now')
    expect(get('.cadence')?.textContent).not.toContain('Shots checked')

    mocks.state.decisions = [{ start: 0, end: 6, converted: false, reason: 'bound' }, ...mocks.state.decisions.slice(1)]
    await expect.poll(() => get('output.note')?.textContent).toBe('Original · no clear camera movement')
    expect(get('output.note')?.textContent).not.toContain('bound')

    const scenesBeforeSkip = mocks.state.decisions
    mocks.state.decisions = [{ start: 0, end: 13, converted: false, reason: 'skipped to keep up' }, ...scenesBeforeSkip.slice(2)]
    await expect.poll(() => get('output.note')?.textContent).toBe('Original · skipped smoothing to keep up')
    await expect.poll(() => [...bar.querySelectorAll<HTMLElement>('[data-scene]')].map(el => el.dataset.scene))
      .toEqual(['original', 'interpolated'])

    mocks.state.decisions = [{
      start: 0,
      end: 6,
      converted: false,
      reason: 'layers are switched off: 2.91% of the frame stays still over one moving track',
      independentPercent: 2.912,
    }, ...scenesBeforeSkip.slice(1)]
    await expect.poll(() => get('output.note')?.textContent).toBe('Original · 2.91% independent motion')
    expect(get('output.note')?.textContent).not.toContain('layers')

    mocks.state.decisions = mocks.state.decisions.map((d) => ({ ...d, converted: false, reason: 'original mode' }))
    const select = get<HTMLSelectElement>('select[aria-label=Interpolation]')
    select.value = 'original'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await expect.poll(() => document.querySelectorAll('.cadence [data-scene="interpolated"]').length).toBe(0)
    expect(document.querySelectorAll('.cadence [data-scene="original"]').length).toBe(3)
    await expect.poll(() => get('output.note')?.textContent).toBe('Original · original mode')

    await click('[role=switch][aria-label=Anime]')
    await expect.poll(() => document.querySelector('.cadence .timeline')).toBeNull()
  } finally {
    await view.unmount()
    container.remove()
  }
}, 20000)

it('floats Anime info popover outside menu layout without reflow or clipping across sizes and input modes', async () => {
  clear()
  for (const [width, height] of [[320, 220], [1280, 720]] as const) {
    const container = document.createElement('div')
    container.style.cssText = `width: ${width}px; height: ${height}px; position: relative;`
    document.body.append(container)
    const source = await input()
    const view = await render(<Player anime source={source} />, { container })
    try {
      const video = get<HTMLVideoElement>('video')
      await expect.poll(() => video.readyState, { timeout: 10000 }).toBeGreaterThanOrEqual(2)
      await click('.settings')
      await click('[role=switch][aria-label=Cadence]')
      await click('.layer-open')

      const menu = get('.popover.layer-settings')
      const playerBox = menu.closest('[data-fullscreen], .control-bar')?.parentElement ?? container
      const beforeMenu = menu.getBoundingClientRect()
      const beforeScroll = get('.cadence').scrollHeight
      const info = get<HTMLButtonElement>('[aria-label="About Anime"]')
      const infoRect = info.getBoundingClientRect()

      // Hover opens popover outside the menu near the pointer without reflow or clipping
      await userEvent.hover(info)
      await expect.poll(() => document.querySelector('[data-cadence-anime-tip]')).toBeTruthy()
      const tip = document.querySelector<HTMLElement>('[data-cadence-anime-tip]')!
      expect(menu.contains(tip)).toBe(false)
      expect(tip.textContent).toContain('FlyHigh')

      const afterMenu = menu.getBoundingClientRect()
      expect(afterMenu.top).toBe(beforeMenu.top)
      expect(afterMenu.height).toBe(beforeMenu.height)
      expect(get('.cadence').scrollHeight).toBe(beforeScroll)

      const tipRect = tip.getBoundingClientRect()
      const boxRect = playerBox.getBoundingClientRect()
      expect(tipRect.left).toBeGreaterThanOrEqual(boxRect.left - 1)
      expect(tipRect.right).toBeLessThanOrEqual(boxRect.right + 1)
      expect(tipRect.top).toBeGreaterThanOrEqual(boxRect.top - 1)
      expect(tipRect.bottom).toBeLessThanOrEqual(boxRect.bottom + 1)

      await userEvent.hover(menu.querySelector('.back')!)
      await expect.poll(() => document.querySelector('[data-cadence-anime-tip]')).toBeNull()

      // Focus + Escape closes tooltip without closing .popover.layer-settings
      info.focus()
      await expect.poll(() => document.querySelector('[data-cadence-anime-tip]')).toBeTruthy()
      await userEvent.keyboard('{Escape}')
      await expect.poll(() => document.querySelector('[data-cadence-anime-tip]')).toBeNull()
      expect(document.querySelector('.popover.layer-settings')).toBeTruthy()
      info.blur()

      // Touch tap opens and tapping outside dismisses
      info.dispatchEvent(new PointerEvent('pointerdown', {
        pointerType: 'touch', clientX: infoRect.left + 6, clientY: infoRect.top + 6, bubbles: true,
      }))
      info.click()
      await expect.poll(() => document.querySelector('[data-cadence-anime-tip]')).toBeTruthy()
      menu.dispatchEvent(new PointerEvent('pointerdown', {
        pointerType: 'touch', clientX: beforeMenu.left + 4, clientY: beforeMenu.top + 4, bubbles: true,
      }))
      await expect.poll(() => document.querySelector('[data-cadence-anime-tip]')).toBeNull()
    } finally {
      await view.unmount()
      container.remove()
    }
  }
}, 30000)

it('resizes playback buffer live via slider or whole-ms input without restarting the layer and resets independently', async () => {
  clear()
  const source = await input()
  const view = await render(<Player anime source={source} />)
  try {
    const video = get<HTMLVideoElement>('video')
    await expect.poll(() => video.readyState, { timeout: 10000 }).toBeGreaterThanOrEqual(2)
    const url = video.currentSrc
    await click('.settings')
    await click('[role=switch][aria-label=Cadence]')
    await expect.poll(() => mocks.anime.mock.calls.length).toBe(1)
    expect(mocks.anime).toHaveBeenCalledWith(expect.objectContaining({ bufferMs: 300 }))

    await click('.layer-open')
    const disclosure = get<HTMLButtonElement>('.cadence button.disclosure')
    expect(disclosure.textContent).toContain('Advanced')
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('.cadence input[type=range]')).toBeNull()

    disclosure.click()
    await expect.poll(() => disclosure.getAttribute('aria-expanded')).toBe('true')
    const slider = get<HTMLInputElement>('.cadence input[aria-label="Playback buffer"]')
    const numberInput = get<HTMLInputElement>('.cadence input[aria-label="Playback buffer in milliseconds"]')
    const estimate = get('.cadence [data-cadence-buffer-estimate]')
    const resetBuffer = get<HTMLButtonElement>('.cadence [data-cadence-buffer-reset]')

    expect(slider.value).toBe('300')
    expect(numberInput.value).toBe('300')
    expect(estimate.textContent).toBe('About 18 frames ahead at 60 fps · 142 MiB at 1080p (1×)')
    expect(getComputedStyle(estimate).textWrap).toBe('balance')
    const keptTogether = [...estimate.querySelectorAll<HTMLElement>('.nowrap')]
    expect(keptTogether.map((el) => el.textContent)).toEqual(['60 fps', '142 MiB at 1080p (1×)'])
    for (const span of keptTogether) expect(span.getClientRects()).toHaveLength(1)
    expect(resetBuffer.disabled).toBe(true)

    setInput(slider, '550')
    await expect.poll(() => mocks.state.bufferMs).toBe(550)
    expect(mocks.setBufferMs).toHaveBeenLastCalledWith(550)
    expect(numberInput.value).toBe('550')
    expect(estimate.textContent).toBe('About 33 frames ahead at 60 fps · 261 MiB at 1080p (1×)')
    expect(resetBuffer.disabled).toBe(false)

    setInput(numberInput, '275')
    await expect.poll(() => mocks.state.bufferMs).toBe(275)
    expect(mocks.setBufferMs).toHaveBeenLastCalledWith(275)
    expect(slider.getAttribute('aria-valuetext')).toBe('275 ms')
    expect(slider.value).toBe('300')
    expect(estimate.textContent).toBe('About 17 frames ahead at 60 fps · 134 MiB at 1080p (1×)')

    // Out-of-range edits clamp on blur
    numberInput.focus()
    setInput(numberInput, '1500')
    expect(mocks.state.bufferMs).toBe(275)
    numberInput.blur()
    await expect.poll(() => mocks.state.bufferMs).toBe(1000)
    expect(numberInput.value).toBe('1000')
    expect(slider.value).toBe('1000')

    numberInput.focus()
    setInput(numberInput, '50')
    numberInput.blur()
    await expect.poll(() => mocks.state.bufferMs).toBe(100)
    expect(numberInput.value).toBe('100')

    expect(mocks.anime).toHaveBeenCalledOnce()
    expect(mocks.stopAnime).not.toHaveBeenCalled()
    expect(mocks.mode).not.toHaveBeenCalled()
    expect(video.currentSrc).toBe(url)

    // Independent from Custom checks reset and Reset playback buffer
    const select = get<HTMLSelectElement>('select[aria-label=Interpolation]')
    select.value = 'custom'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await expect.poll(() => !!control('Reversed motion')).toBe(true)
    const frameError = get<HTMLInputElement>('input[aria-label="Frame error"]')
    setInput(frameError, '4')
    await expect.poll(() => JSON.parse(localStorage.getItem(preference + '.settings')!).checks.frameErrorPercent).toBe(4)

    resetBuffer.click()
    await expect.poll(() => mocks.state.bufferMs).toBe(300)
    expect(resetBuffer.disabled).toBe(true)
    expect(JSON.parse(localStorage.getItem(preference + '.settings')!).checks.frameErrorPercent).toBe(4)

    setInput(slider, '650')
    await expect.poll(() => mocks.state.bufferMs).toBe(650)
    const resetChecks = [...document.querySelectorAll<HTMLButtonElement>('.cadence button.reset')]
      .find((el) => el.textContent === 'Reset Cadence checks')!
    resetChecks.click()
    await expect.poll(() => select.value).toBe('auto')
    expect(mocks.state.bufferMs).toBe(650)
    expect(JSON.parse(localStorage.getItem(preference + '.settings')!).bufferMs).toBe(650)
  } finally {
    await view.unmount()
  }
}, 20000)

it('keeps frame rate, blur and buffer across FlyHigh and remount without applying them to FlyHigh', async () => {
  clear()
  const source = await input()
  let view = await render(<Player anime source={source} />)
  try {
    const video = get<HTMLVideoElement>('video')
    await expect.poll(() => video.readyState, { timeout: 10000 }).toBeGreaterThanOrEqual(2)
    await click('.settings')
    await click('[role=switch][aria-label=Cadence]')
    await expect.poll(() => mocks.anime.mock.calls.length).toBe(1)
    await click('.layer-open')
    choose('Frame rate', '36')
    await expect.poll(() => mocks.setPictureRate.mock.lastCall).toEqual([36])
    choose('Motion blur', 'light')
    await expect.poll(() => mocks.setMotionBlur.mock.lastCall).toEqual(['light'])
    await click('.cadence button.disclosure')
    setInput(get<HTMLInputElement>('.cadence input[aria-label="Playback buffer"]'), '550')
    await expect.poll(() => mocks.state.bufferMs).toBe(550)

    await click('[role=switch][aria-label=Anime]')
    await expect.poll(() => mocks.other.mock.calls.length).toBe(1)
    expect(document.querySelector('.cadence button.disclosure')).toBeNull()
    expect(document.querySelector('.cadence input[aria-label="Playback buffer"]')).toBeNull()
    expect(control('Frame rate')).toBeNull()
    expect(control('Motion blur')).toBeNull()

    await click('[role=switch][aria-label=Anime]')
    await expect.poll(() => mocks.anime.mock.calls.length).toBe(2)
    expect(mocks.anime).toHaveBeenLastCalledWith(expect.objectContaining({ bufferMs: 550, pictureRate: 36, motionBlur: 'light' }))
    expect(control('Frame rate').value).toBe('36')
    expect(control('Motion blur').value).toBe('light')
  } finally {
    await view.unmount()
  }

  view = await render(<Player anime source={source} />)
  try {
    const video = get<HTMLVideoElement>('video')
    await expect.poll(() => video.readyState, { timeout: 10000 }).toBeGreaterThanOrEqual(2)
    await click('.settings')
    await click('[role=switch][aria-label=Cadence]')
    await expect.poll(() => mocks.anime.mock.calls.length).toBe(3)
    expect(mocks.anime).toHaveBeenLastCalledWith(expect.objectContaining({ bufferMs: 550, pictureRate: 36, motionBlur: 'light' }))
  } finally {
    await view.unmount()
  }
}, 20000)

it('supports keyboard controls and avoids horizontal overflow in a narrow 320x220 player', async () => {
  clear()
  const container = document.createElement('div')
  container.style.cssText = 'width: 320px; height: 220px; position: relative;'
  document.body.append(container)
  const source = await input()
  const view = await render(<Player anime source={source} />, { container })
  try {
    const video = get<HTMLVideoElement>('video')
    await expect.poll(() => video.readyState, { timeout: 10000 }).toBeGreaterThanOrEqual(2)
    await click('.settings')
    await click('[role=switch][aria-label=Cadence]')
    await click('.layer-open')

    const menu = get('.popover.layer-settings')
    const rate = control('Frame rate')
    const blur = control('Motion blur')
    expect(rate.getBoundingClientRect().width).toBe(blur.getBoundingClientRect().width)
    rate.focus()
    await userEvent.keyboard('{ArrowUp}')
    await expect.poll(() => rate.value).toBe('48')
    await userEvent.keyboard('{Tab}')
    expect(document.activeElement).toBe(blur)
    await userEvent.keyboard('{ArrowDown}')
    await expect.poll(() => blur.value).toBe('light')
    expect(video.playbackRate).toBe(1)
    const disclosure = get<HTMLButtonElement>('.cadence button.disclosure')
    disclosure.focus()
    await userEvent.keyboard('{Enter}')
    await expect.poll(() => disclosure.getAttribute('aria-expanded')).toBe('true')

    const slider = get<HTMLInputElement>('.cadence input[aria-label="Playback buffer"]')
    slider.focus()
    await userEvent.keyboard('{ArrowRight}')
    await expect.poll(() => mocks.state.bufferMs).toBe(350)
    await userEvent.keyboard('{ArrowLeft}')
    await expect.poll(() => mocks.state.bufferMs).toBe(300)

    const numberInput = get<HTMLInputElement>('.cadence input[aria-label="Playback buffer in milliseconds"]')
    numberInput.focus()
    setInput(numberInput, '425')
    await userEvent.keyboard('{Enter}')
    await expect.poll(() => mocks.state.bufferMs).toBe(425)
    expect(video.currentTime).toBe(0)

    const narrowEstimate = get('.cadence [data-cadence-buffer-estimate]')
    expect(getComputedStyle(narrowEstimate).textWrap).toBe('balance')
    expect(narrowEstimate.querySelector('.nowrap')!.getClientRects()).toHaveLength(1)
    const menuRect = menu.getBoundingClientRect()
    expect(menu.scrollWidth).toBeLessThanOrEqual(menu.clientWidth + 1)
    const scroller = get('.cadence')
    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth + 1)
    for (const el of [
      rate,
      blur,
      disclosure,
      slider,
      numberInput,
      get<HTMLElement>('.cadence [data-cadence-buffer-reset]'),
    ]) {
      const rect = el.getBoundingClientRect()
      expect(rect.left).toBeGreaterThanOrEqual(menuRect.left - 1)
      expect(rect.right).toBeLessThanOrEqual(menuRect.right + 1)
    }

    const resetButton = get<HTMLButtonElement>('.cadence [data-cadence-buffer-reset]')
    resetButton.focus()
    await userEvent.keyboard('{Enter}')
    await expect.poll(() => mocks.state.bufferMs).toBe(300)
  } finally {
    await view.unmount()
    container.remove()
  }
}, 20000)

it('keeps sticky back header opaque over scrolled rows in Advanced and Custom and keeps controls reachable by wheel, Tab, and pointer', async () => {
  clear()
  for (const [width, height] of [[1100, 720], [320, 220]] as const) {
    clear()
    const container = document.createElement('div')
    container.style.cssText = `width: ${width}px; height: ${height}px; position: relative;`
    document.body.append(container)
    const source = await input()
    const view = await render(<Player anime source={source} />, { container })
    try {
      const video = get<HTMLVideoElement>('video')
      await expect.poll(() => video.readyState, { timeout: 10000 }).toBeGreaterThanOrEqual(2)
      await click('.settings')
      await click('[role=switch][aria-label=Cadence]')
      await click('.layer-open')

      const menu = get('.popover.layer-settings')
      const back = get<HTMLButtonElement>('.popover.layer-settings button.back')
      const scroller = get('.cadence')
      const select = get<HTMLSelectElement>('select[aria-label=Interpolation]')
      select.value = 'keep'
      select.dispatchEvent(new Event('change', { bubbles: true }))
      await expect.poll(() => get('.cadence .warn')?.textContent).toContain('artifacts')

      const disclosure = get<HTMLButtonElement>('.cadence button.disclosure')
      disclosure.click()
      await expect.poll(() => disclosure.getAttribute('aria-expanded')).toBe('true')

      const slider = get<HTMLInputElement>('.cadence input[aria-label="Playback buffer"]')
      const numberInput = get<HTMLInputElement>('.cadence input[aria-label="Playback buffer in milliseconds"]')
      setInput(slider, '500')
      await expect.poll(() => mocks.state.bufferMs).toBe(500)
      const resetButton = get<HTMLButtonElement>('.cadence [data-cadence-buffer-reset]')
      expect(resetButton.disabled).toBe(false)
      const estimate = get('.cadence [data-cadence-buffer-estimate]')
      const keptTogether = [...estimate.querySelectorAll<HTMLElement>('.nowrap')]
      expect(keptTogether.map((el) => el.textContent)).toEqual(['60 fps', '237 MiB at 1080p (1×)'])
      for (const span of keptTogether) expect(span.getClientRects()).toHaveLength(1)

      // Opaque sticky header styles and non-oversized disclosure chevron SVG
      const backStyle = getComputedStyle(back)
      expect(backStyle.position).toBe('sticky')
      expect(backStyle.backgroundColor).toBe('rgb(28, 28, 28)')
      expect(parseFloat(backStyle.borderBottomWidth)).toBeGreaterThanOrEqual(1)
      expect(Number(backStyle.zIndex)).toBeGreaterThanOrEqual(3)
      const chevronRect = disclosure.querySelector('svg')!.getBoundingClientRect()
      expect(chevronRect.width).toBeLessThanOrEqual(18)
      expect(chevronRect.height).toBeLessThanOrEqual(18)

      // Keep tab stops in a separate scroll area so the header can never cover them.
      expect(scroller.getBoundingClientRect().top).toBeGreaterThanOrEqual(back.getBoundingClientRect().bottom - 1)
      expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight + 10)
      const wheelEvent = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 })
      scroller.dispatchEvent(wheelEvent)
      expect(wheelEvent.defaultPrevented).toBe(false)

      const assertHeaderOnTop = async (scrollTop: number) => {
        scroller.scrollTop = scrollTop
        await new Promise((r) => requestAnimationFrame(() => r(undefined)))
        expect(scroller.scrollTop).toBeGreaterThan(0)
        const menuRect = menu.getBoundingClientRect()
        const backRect = back.getBoundingClientRect()
        expect(Math.round(backRect.top)).toBe(Math.round(menuRect.top))
        expect(backRect.width).toBeGreaterThanOrEqual(menu.clientWidth - 1)
        const midY = backRect.top + backRect.height / 2
        for (const frac of [0.15, 0.5, 0.85]) {
          const hit = document.elementFromPoint(backRect.left + backRect.width * frac, midY)
          expect(back.contains(hit)).toBe(true)
        }
        return { menuRect, backRect }
      }

      // Scroll mid-way so the Cadence row sits at the top edge, and all the way down
      await assertHeaderOnTop(44)
      await assertHeaderOnTop(scroller.scrollHeight)

      // Tab forward from back button through buffer controls and Shift+Tab back up without slipping under sticky header
      scroller.scrollTop = 0
      back.focus()
      const visited: HTMLElement[] = []
      const targets: HTMLElement[] = [control('Frame rate'), control('Motion blur'), numberInput, slider, resetButton]
      for (let i = 0; i < 12; i++) {
        await userEvent.keyboard('{Tab}')
        const active = document.activeElement as HTMLElement | null
        if (!active || !menu.contains(active)) break
        if (targets.includes(active)) {
          visited.push(active)
          await new Promise((r) => requestAnimationFrame(() => r(undefined)))
          const menuRect = menu.getBoundingClientRect()
          const backRect = back.getBoundingClientRect()
          const elRect = active.getBoundingClientRect()
          expect(elRect.top).toBeGreaterThanOrEqual(backRect.bottom - 1)
          expect(elRect.bottom).toBeLessThanOrEqual(menuRect.bottom + 1)
          const hit = document.elementFromPoint(elRect.left + elRect.width / 2, elRect.top + elRect.height / 2)
          expect(active.contains(hit)).toBe(true)
        }
        if (visited.length === targets.length) break
      }
      expect(visited).toEqual(targets)

      const animeSwitch = get<HTMLButtonElement>('[role=switch][aria-label=Anime]')
      for (let i = 0; i < 12; i++) {
        await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
        const active = document.activeElement as HTMLElement | null
        if (!active) break
        if (active === select || active === disclosure || active === animeSwitch || targets.includes(active)) {
          await new Promise((r) => requestAnimationFrame(() => r(undefined)))
          const menuRect = menu.getBoundingClientRect()
          const backRect = back.getBoundingClientRect()
          const elRect = active.getBoundingClientRect()
          expect(elRect.top).toBeGreaterThanOrEqual(backRect.bottom - 1)
          expect(elRect.bottom).toBeLessThanOrEqual(menuRect.bottom + 1)
        }
        if (active === animeSwitch) break
      }
      expect(document.activeElement).toBe(animeSwitch)

      // Pointer reachability after scrolling to bottom in Advanced
      const { menuRect, backRect } = await assertHeaderOnTop(scroller.scrollHeight)
      for (const control of targets) {
        control.scrollIntoView({ block: 'nearest' })
        await new Promise((r) => requestAnimationFrame(() => r(undefined)))
        const rect = control.getBoundingClientRect()
        expect(rect.top).toBeGreaterThanOrEqual(backRect.bottom - 1)
        expect(rect.bottom).toBeLessThanOrEqual(menuRect.bottom + 1)
        expect(control.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))).toBe(true)
      }
      await userEvent.click(resetButton)
      await expect.poll(() => mocks.state.bufferMs).toBe(300)

      // Custom mode + Advanced open: scroll mid-way and bottom, confirm header stays opaque on top and resets remain unobstructed
      select.value = 'custom'
      select.dispatchEvent(new Event('change', { bubbles: true }))
      await expect.poll(() => !!control('Reversed motion')).toBe(true)
      await assertHeaderOnTop(180)
      const customBottom = await assertHeaderOnTop(scroller.scrollHeight)
      const resetChecks = [...document.querySelectorAll<HTMLButtonElement>('.cadence button.reset')]
        .find((el) => el.textContent === 'Reset Cadence checks')!
      resetChecks.scrollIntoView({ block: 'nearest' })
      await new Promise((r) => requestAnimationFrame(() => r(undefined)))
      const rcRect = resetChecks.getBoundingClientRect()
      expect(rcRect.top).toBeGreaterThanOrEqual(customBottom.backRect.bottom - 1)
      expect(rcRect.bottom).toBeLessThanOrEqual(customBottom.menuRect.bottom + 1)
    } finally {
      await view.unmount()
      container.remove()
    }
  }
}, 30000)
