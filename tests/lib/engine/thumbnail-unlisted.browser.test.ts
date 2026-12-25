import type { GeneratedThumbnail } from '../../../src/lib/engine'

import { afterEach, expect, it } from 'vite-plus/test'

import { createThumbnailGenerator } from '../../../src/lib/engine'
import { playerAssets } from '../../../src/asset-urls'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

const start = async (film: string, readsDownload: boolean) => {
  const bytes = await (await fetch(film)).arrayBuffer()
  let shown: GeneratedThumbnail[] = []
  const generator = await createThumbnailGenerator({
    publicPath: playerAssets.publicPath, workerUrl: playerAssets.libavWorkerUrl, length: bytes.byteLength, readsDownload,
    read: async (offset, size) => bytes.slice(offset, offset + size),
    onThumbnails: (all) => { shown = all.filter(({ url }) => url) },
  })
  cleanups.push(() => generator.destroy())
  generator.update()
  return () => shown
}

/** How light a preview is. The film gets lighter by 2 levels every second. */
const lightOf = async ({ url }: GeneratedThumbnail) => {
  const image = await createImageBitmap(await (await fetch(url)).blob())
  const context = new OffscreenCanvas(1, 1).getContext('2d')!
  context.drawImage(image, 0, 0, 1, 1)
  return context.getImageData(0, 0, 1, 1).data[0]!
}

// the index of the second one ends after its first fragments
it.each(['/unlisted.ts', '/fragments.mp4'])('shows each part of a film without a whole index (%s)', async (film) => {
  const shown = await start(film, false)
  // one every 5 s, and by its encoder the film can end just behind the last
  await expect.poll(() => shown().length, { timeout: 30_000 }).toBeGreaterThan(17)
  const lights = await Promise.all(shown().map(lightOf))
  expect(lights.slice(1).filter((light, i) => Math.abs(light - lights[i]! - 10) > 4)).toEqual([])
})

it('does not show its first picture for all of it where a read is a download', async () => {
  const shown = await start('/unlisted.ts', true)
  await expect.poll(() => shown().length).toBe(1)
  expect(shown()[0]!.endTime).toBeLessThan(6)
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  expect(shown()).toHaveLength(1)
})
