import { afterEach, expect, it } from 'vite-plus/test'

import { startPlayback } from '../../../src/lib/engine'
import { playerAssets } from '../../../src/asset-urls'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

it('leaves the element to the latest start when an older one is slower to open its file', async () => {
  const video = document.createElement('video')
  video.muted = true
  const subtitles = document.createElement('div')
  document.body.append(video, subtitles)
  cleanups.push(() => { video.remove(); subtitles.remove() })
  const start = async (fixture: string, opened?: Promise<void>) => {
    const bytes = await (await fetch(fixture)).arrayBuffer()
    const controller = await startPlayback({
      ...playerAssets, videoElement: video, subtitleContainer: subtitles, length: bytes.byteLength,
      read: async (offset, size) => {
        await opened
        return bytes.slice(offset, offset + size)
      },
    })
    cleanups.push(() => controller.destroy())
  }

  let open!: () => void
  const older = start('/loud-tone.mkv', new Promise<void>((resolve) => { open = resolve }))
  await new Promise((resolve) => setTimeout(resolve, 200))
  await start('/test-video.mkv')
  await expect.poll(() => video.readyState, { timeout: 8000 }).toBeGreaterThanOrEqual(2)
  const { src, duration } = video
  open()
  await expect(older).rejects.toThrow('Cancelled')
  expect([video.src, video.duration]).toEqual([src, duration])
  expect(video.readyState).toBeGreaterThanOrEqual(2)
}, 30_000)
