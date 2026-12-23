import type { Playing } from '../../src/app/use-playback'
import type { useApp } from '../../src/app/workspace'

import { expect, it } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import { PlayerView } from '../../src/app/player'
import { Workspace } from '../../src/app/workspace'
import { playerAssets } from '../../src/asset-urls'

it('does not take the end of a film that showed nothing for one that was played', async () => {
  const film = new Uint8Array(await (await fetch('/test-video.mp4')).arrayBuffer())
  const header = new TextDecoder('latin1').decode(film).indexOf('mdat') + 4
  // it fails at its first picture, and from then on nothing comes after its header
  film.fill(0, header)
  let end = film.length
  document.addEventListener('error', () => { end = header }, true)
  const read = async (offset: number, size: number) => film.slice(offset, Math.min(offset + size, end)).buffer

  const ends: boolean[] = []
  const playback = { ended: (played: boolean) => ends.push(played), giveUp: () => {}, remember: () => {} }
  const app = { items: new Map(), history: {}, playback } as unknown as ReturnType<typeof useApp>
  const playing = {
    item: { id: 'film', name: 'Film.mp4' }, source: { read, length: film.length, publicPath: playerAssets.publicPath }, subtitles: [], start: 0,
  } as unknown as Playing
  const ended = new Promise(done => document.addEventListener('ended', () => setTimeout(done), true))
  // or it may not start by itself
  await userEvent.click(document.body)
  await render(<Workspace.Provider value={app}><PlayerView playing={playing} leave={() => {}} /></Workspace.Provider>)
  await ended
  expect(new Set(ends)).toEqual(new Set([false]))
}, 20_000)
