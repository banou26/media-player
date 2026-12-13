import { afterEach, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import { useCadence } from '../../../src/lib/cadence'
import { MediaPlayer } from '../../../src/lib'
import { playerAssets } from '../../../src/asset-urls'
import { preference } from '../../../src/lib/cadence/preferences'

const mocks = vi.hoisted(() => {
  const stopAnime = vi.fn()
  const stopOther = vi.fn()
  const mode = vi.fn()
  const anime = vi.fn(() => ({
    onOutput: vi.fn(), destroy: stopAnime, setMode: mode, stats: () => ({ visible: false }),
    decisions: () => [
      { start: 0, end: 15, converted: false, reason: '2.18% independent motion' },
      { start: 15, end: 18, converted: true, reason: 'moved' },
    ],
  }))
  const other = vi.fn(() => ({ onOutput: vi.fn(), destroy: stopOther }))
  return { anime, other, stopAnime, stopOther, mode }
})
vi.mock('@banou/cadence', () => ({ attachCadence: mocks.anime }))
vi.mock('../../../src/lib/flyhigh', () => ({ attachFlyHigh: mocks.other }))

const assets = {
  workerUrl: '/worker.js',
  flyHigh: { wasmUrl: '/module.wasm', graphUrl: '/graph', weightsUrl: '/weights', manifestUrl: '/manifest' },
}
const input = async () => {
  const blob = await (await fetch('/test-video.mkv')).blob()
  return { size: blob.size, read: (pos: number, len: number) => blob.slice(pos, pos + len).arrayBuffer() }
}
const Player = ({ anime, source }: { anime?: boolean, source: Awaited<ReturnType<typeof input>> }) => {
  const layer = useCadence(assets, anime)
  return <MediaPlayer {...source} {...playerAssets} thumbnailsEnabled={false} readsDownload videoLayer={layer} />
}

const get = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const click = async (selector: string) => {
  await expect.poll(() => !!get(selector)).toBe(true)
  get(selector).click()
}
const clear = () => {
  localStorage.removeItem(preference)
  localStorage.removeItem(preference + '.settings')
}
afterEach(() => { clear(); vi.restoreAllMocks(); vi.clearAllMocks() })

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
    await expect.poll(() => document.querySelectorAll('.cadence select').length).toBe(7)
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
