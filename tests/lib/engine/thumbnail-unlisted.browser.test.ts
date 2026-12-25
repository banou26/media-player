import type { GeneratedThumbnail } from '../../../src/lib/engine'

import { afterEach, expect, it } from 'vite-plus/test'

import { createThumbnailGenerator } from '../../../src/lib/engine'
import { playerAssets } from '../../../src/asset-urls'
import { openFilm } from './matroska.fixture'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

const start = async (bytes: Uint8Array<ArrayBuffer>, readsDownload = false) => {
  let shown: GeneratedThumbnail[] = []
  const generator = await createThumbnailGenerator({
    publicPath: playerAssets.publicPath, workerUrl: playerAssets.libavWorkerUrl, length: bytes.byteLength, readsDownload,
    read: async (offset, size) => bytes.slice(offset, offset + size).buffer,
    onThumbnails: (all) => { shown = all.filter(({ url }) => url) },
  })
  cleanups.push(() => generator.destroy())
  generator.update()
  return { shown: () => shown, point: generator.prioritize }
}

/** The first seconds of a film of 90 s. */
const film = async (name: string, seconds = 90) => {
  const bytes = new Uint8Array(await (await fetch('/' + name)).arrayBuffer())
  return bytes.slice(0, bytes.length * seconds / 90)
}

/** How light a preview is. The film gets lighter by 2 levels every second. */
const lightOf = async ({ url }: GeneratedThumbnail) => {
  const image = await createImageBitmap(await (await fetch(url)).blob())
  const context = new OffscreenCanvas(1, 1).getContext('2d')!
  context.drawImage(image, 0, 0, 1, 1)
  return context.getImageData(0, 0, 1, 1).data[0]!
}

// the index of the second one ends after its first fragments
it.each([['unlisted.ts', 90], ['fragments.mp4', 90], ['unlisted.ts', 8]])('shows each part of a film without a whole index (%s, %i s)', async (name, seconds) => {
  const { shown } = await start(await film(name, seconds))
  // one every 5 s, and by its encoder the film can end just behind the last
  await expect.poll(() => shown().length, { timeout: 30_000 }).toBeGreaterThanOrEqual(Math.ceil(seconds / 5))
  const lights = await Promise.all(shown().map(lightOf))
  expect(lights.slice(1).filter((light, i) => Math.abs(light - lights[i]! - 10) > 4)).toEqual([])
})

it('does not show its first picture for all of it where a read is a download', async () => {
  const { shown } = await start(await film('unlisted.ts'), true)
  await expect.poll(() => shown().length).toBe(1)
  expect(shown()[0]!.endTime).toBeLessThan(6)
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  expect(shown()).toHaveLength(1)
})

it('shows where the viewer points in a film that lasts longer than it says', async () => {
  const { bytes, nameLength } = await openFilm('step-tone.mkv')
  nameLength(1)
  // without the index, which is behind the pictures
  const { shown, point } = await start(bytes.slice(0, bytes.length * 0.9))
  point(40)
  await expect.poll(() => shown().some(({ startTime, endTime }) => startTime <= 40 && 40 < endTime)).toBe(true)
})
