import type { Playing } from '../../src/app/use-playback'
import type { useApp } from '../../src/app/workspace'

import { expect, it, vi } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import { decodeSong } from '../../src/app/decoded-song'
import { playNative } from '../../src/app/native-source'
import { PlayerView } from '../../src/app/player'
import { Workspace } from '../../src/app/workspace'
import { playerAssets } from '../../src/asset-urls'

const show = (playing: Partial<Playing>, ended = (_played: boolean) => {}) => {
  const playback = { ended, giveUp: () => {}, remember: () => {} }
  const app = { items: new Map(), history: {}, playback } as unknown as ReturnType<typeof useApp>
  const film = { item: { id: 'film', name: 'Film.mp4' }, subtitles: [], start: 0, ...playing } as unknown as Playing
  return render(<Workspace.Provider value={app}><PlayerView playing={film} leave={() => {}} /></Workspace.Provider>)
}

it('does not take the end of a film that showed nothing for one that was played', async () => {
  const film = new Uint8Array(await (await fetch('/test-video.mp4')).arrayBuffer())
  const header = new TextDecoder('latin1').decode(film).indexOf('mdat') + 4
  // it fails at its first picture, and from then on nothing comes after its header
  film.fill(0, header)
  let end = film.length
  document.addEventListener('error', () => { end = header }, true)
  const read = async (offset: number, size: number) => film.slice(offset, Math.min(offset + size, end)).buffer

  const ends: boolean[] = []
  // or it may not start by itself
  await userEvent.click(document.body)
  await show({ source: { read, length: film.length, publicPath: playerAssets.publicPath } }, played => ends.push(played))
  await expect.poll(() => new Set(ends), { timeout: 15_000 }).toEqual(new Set([false]))
}, 20_000)

it('does not go on loading what the browser cannot play', async () => {
  // or it may not start by itself
  await userEvent.click(document.body)
  const { container, getByRole } = await show({ input: new File(['no film'], 'Film.mp4') })
  await expect.element(getByRole('alert')).toHaveTextContent('Could not play this source. Try another file or link.')
  // the button tells it a moment after the ring
  await expect.element(getByRole('button', { name: 'Play', exact: true })).toBeVisible()
  const turning = () => [...container.querySelectorAll('div')].filter(one => getComputedStyle(one, '::after').animationName !== 'none')
  await expect.poll(turning).toHaveLength(0)
}, 20_000)

it('plays a song to its end with no sound output', async () => {
  const song = new File([await (await fetch('/song.webm')).blob()], 'Song.webm')
  const audio = document.createElement('audio')
  const report = vi.fn()
  // or it may not start by itself
  await userEvent.click(document.body)
  const close = playNative(audio, song, { play: true, report })
  await expect.poll(() => audio.ended).toBe(true)
  expect(report).not.toHaveBeenCalledWith('failed')
  close()
}, 20_000)

it('plays a song through our decoder to its end, or says that it cannot where there is no sound output', async () => {
  const song = new File([await (await fetch('/song.wma')).blob()], 'Song.wma')
  const audio = document.createElement('audio')
  const report = vi.fn()
  const failed = () => report.mock.lastCall?.[0] === 'failed'
  // or it may not start by itself
  await userEvent.click(document.body)
  const close = playNative(audio, song, { play: true, report })
  await expect.poll(() => audio.currentTime > 0 || failed()).toBe(true)
  audio.currentTime = 89
  await expect.poll(() => audio.ended || failed()).toBe(true)
  close()
})

it('begins a song that our decoder plays where it was told to before there was any sound', async () => {
  const audio = document.createElement('audio')
  // which does not say how long it is
  const close = decodeSong(audio, new File([await (await fetch('/song.thd')).blob()], 'Song.thd'))
  audio.currentTime = 3
  await expect.poll(() => audio.readyState).toBeGreaterThan(HTMLMediaElement.HAVE_CURRENT_DATA)
  expect(audio.currentTime).toBe(3)
  close()
})
