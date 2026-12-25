import type { Media } from '../../src/app/library'
import type { useApp } from '../../src/app/workspace'

import { expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import { Artwork } from '../../src/app/artwork'
import { Workspace } from '../../src/app/workspace'
import { isGecko } from '../../src/lib/engine/picture-in-picture'
import { openFilm } from '../lib/engine/matroska.fixture'

const card = async (film: string, bytes?: BlobPart) => {
  const entry = new File([bytes ?? await (await fetch(film)).blob()], 'Film.webm')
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

const colour = async (image: HTMLImageElement) => {
  await image.decode()
  const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')!
  context.drawImage(image, 0, 0, 1, 1)
  return [...context.getImageData(0, 0, 1, 1).data]
}

it('takes the picture of a card from within the film where no index leads there', async () => {
  // the film gets lighter by 2 levels every second
  expect((await colour(await card('/unlisted.ts')))[0]).toBeGreaterThan(20)
})

// a second of red, one of green and two more, each from its own keyframe
it('takes the picture of a card behind the start, where many a film is still black', async () => {
  const [red, green] = await colour(await card('/software-mpeg4.mkv'))
  expect(green! - red!).toBeGreaterThan(150)
})

it('takes the first picture for the card of a heavy film without an index, and does not read on for another', async () => {
  const { nameLength, pad } = await openFilm('software-mpeg4.mkv')
  // as one that was cut off names it
  nameLength(300)
  // 72 MB in its last three seconds
  const film = await pad(1, 1_000_000, 1)
  const slice = vi.spyOn(Blob.prototype, 'slice')
  try {
    const [red, green] = await colour(await card('heavy', film))
    expect(red! - green!).toBeGreaterThan(150)
    expect(slice.mock.calls.reduce((sum, [from = 0, to = 0]) => sum + to - from, 0)).toBeLessThan(45e6)
  } finally { slice.mockRestore() }
})
