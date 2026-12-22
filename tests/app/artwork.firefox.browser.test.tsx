import type { Media } from '../../src/app/library'
import type { useApp } from '../../src/app/workspace'

import { expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import { Artwork } from '../../src/app/artwork'
import { Workspace } from '../../src/app/workspace'
import { isGecko } from '../../src/lib/engine/picture-in-picture'

it('shows the card of an HDR film as the player shows the film', async () => {
  const entry = new File([await (await fetch('/native-hdr-pq.webm')).blob()], 'Film.webm')
  const app = { access: new Map([['film', { entry }]]), history: {}, playback: {} } as unknown as ReturnType<typeof useApp>
  const { container } = await render(
    <Workspace.Provider value={app}><Artwork item={{ id: 'film', name: entry.name } as Media} /></Workspace.Provider>)
  await expect.poll(() => container.querySelector('img'), { timeout: 8000 }).not.toBeNull()
  const image = container.querySelector('img')!
  await image.decode()
  const context = Object.assign(document.createElement('canvas'), { width: 320, height: 180 }).getContext('2d')!
  context.drawImage(image, 0, 0, 320, 180)
  const [black, , paper, white, red] = [[40, 60], [120, 60], [200, 60], [280, 60], [40, 150]].map(([x, y]) => context.getImageData(x!, y!, 1, 1).data)
  expect(black![1]).toBeLessThan(8)
  expect(white![1]).toBeGreaterThan(240)
  // the others convert by themselves, to a white of their own
  if (!isGecko()) return
  expect(Math.abs(paper![1]! - 229)).toBeLessThan(12)
  for (const [channel, value] of [150, 37, 39].entries()) expect(Math.abs(red![channel]! - value)).toBeLessThan(16)
  expect(document.querySelector('filter')).toBeNull()
}, 20_000)
