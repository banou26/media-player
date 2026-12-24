import type { Media } from '../../src/app/library'
import type { useApp } from '../../src/app/workspace'

import { expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import { Artwork } from '../../src/app/artwork'
import { Workspace } from '../../src/app/workspace'
import { isGecko } from '../../src/lib/engine/picture-in-picture'

const card = async (film: string) => {
  const entry = new File([await (await fetch(film)).blob()], 'Film.webm')
  const app = { access: new Map([[film, { entry }]]), history: {}, playback: {} } as unknown as ReturnType<typeof useApp>
  const { container } = await render(
    <Workspace.Provider value={app}><Artwork item={{ id: film, name: entry.name } as Media} /></Workspace.Provider>)
  await expect.poll(() => container.querySelector('img')).not.toBeNull()
  return container.querySelector('img')!
}

it('takes the picture of a card once the browser has it', async () => {
  // as on a busy machine, where `seeked` comes first
  const native = HTMLVideoElement.prototype.requestVideoFrameCallback
  let shown = false
  const late = vi.spyOn(HTMLVideoElement.prototype, 'requestVideoFrameCallback').mockImplementation(function (this: HTMLVideoElement, callback) {
    return native.call(this, (...frame) => setTimeout(() => { shown = true; callback(...frame) }, 300))
  })
  const { drawImage } = CanvasRenderingContext2D.prototype
  const drawn: boolean[] = []
  const draw = vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage').mockImplementation(function (this: CanvasRenderingContext2D, ...args) {
    drawn.push(shown)
    return Reflect.apply(drawImage, this, args)
  })
  try {
    await card('/test-video.mp4')
    expect(drawn).toEqual([true])
  } finally {
    late.mockRestore()
    draw.mockRestore()
  }
})

it('shows the card of an HDR film as the player shows the film', async () => {
  const image = await card('/native-hdr-pq.webm')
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
})

it('takes the picture of a card from within the film where no index leads there', async () => {
  const image = await card('/unlisted.ts')
  await image.decode()
  const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')!
  context.drawImage(image, 0, 0, 1, 1)
  // the film gets lighter by 2 levels every second
  expect(context.getImageData(0, 0, 1, 1).data[0]).toBeGreaterThan(20)
})
