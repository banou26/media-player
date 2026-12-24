import type { GeneratedThumbnail } from '../../../src/lib/engine'

import { afterEach, expect, it } from 'vite-plus/test'

import { createThumbnailGenerator } from '../../../src/lib/engine'
import { playerAssets } from '../../../src/asset-urls'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

const start = async (readsDownload: boolean) => {
  const bytes = await (await fetch('/unlisted.ts')).arrayBuffer()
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

it('shows each part of a film that has no index', async () => {
  const shown = await start(false)
  await expect.poll(() => shown().length, { timeout: 30_000 }).toBe(18)
  const lights = await Promise.all(shown().map(lightOf))
  expect(lights.slice(1).filter((light, i) => Math.abs(light - lights[i]! - 10) > 4)).toEqual([])
})

it('does not show its first picture for all of it where a read is a download', async () => {
  const shown = await start(true)
  await expect.poll(() => shown().length).toBe(1)
  expect(shown()[0]!.endTime).toBeLessThan(6)
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  expect(shown()).toHaveLength(1)
})
