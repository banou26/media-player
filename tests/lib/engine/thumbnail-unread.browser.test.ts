import { afterEach, expect, it } from 'vite-plus/test'

import { createThumbnailGenerator } from '../../../src/lib/engine'
import { playerAssets } from '../../../src/asset-urls'

const cleanups: (() => void)[] = []
const busy = () => Object.assign(new Error('HTTP 429'), { status: 429 })
/** Where the film's index is, behind the film itself. */
const INDEX = 11_000_000
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

/** Makes a preview every so many seconds of a minute of film. Each needs a read of its own, which fails with what `fails` gives. */
const start = async (interval: number, fails: (offset: number) => Error | false) => {
  const bytes = await (await fetch('/normalizer-flac.mkv')).arrayBuffer()
  const made = new Set<number>()
  let failed = 0
  const generator = await createThumbnailGenerator({
    publicPath: playerAssets.publicPath, workerUrl: playerAssets.libavWorkerUrl, length: bytes.byteLength, interval,
    read: async (offset, size) => {
      const failure = fails(offset)
      if (!failure) return bytes.slice(offset, offset + size)
      failed++
      throw failure
    },
    onThumbnails: (all) => { for (const { url, startTime } of all) if (url) made.add(startTime) },
  })
  cleanups.push(() => generator.destroy())
  generator.update()
  return { made: () => [...made].sort((a, b) => a - b), failed: () => failed }
}

it('makes a preview once its server is no longer busy, however often it asked', async () => {
  const from = performance.now()
  const { made, failed } = await start(20, (offset) =>
    offset > 1_000_000 && offset < INDEX && performance.now() - from < 6_000 && busy())
  await expect.poll(made).toEqual([0, 20, 40])
  expect(failed()).toBeLessThan(20)
})

it('does not take the part of an index that a busy server gave for all of it', async () => {
  await expect(start(10, (offset) => offset > INDEX && busy())).rejects.toThrow('HTTP 429')
})

it('makes the others beside one whose place cannot be read, and leaves that one after some tries', async () => {
  const { made, failed } = await start(10, (offset) => offset > 3_500_000 && offset < 5_000_000 && new TypeError('Failed to fetch'))
  await expect.poll(made).toEqual([0, 10, 30, 40, 50])
  await new Promise((resolve) => setTimeout(resolve, 4_000))
  const tried = failed()
  await new Promise((resolve) => setTimeout(resolve, 2_500))
  expect(failed()).toBe(tried)
  expect(made()).toHaveLength(5)
})
