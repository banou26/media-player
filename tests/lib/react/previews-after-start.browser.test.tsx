import { afterEach, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'

const containers: HTMLElement[] = []
afterEach(() => { for (const container of containers.splice(0)) container.remove() })

// a server can answer one request at a time, and a slow line carries one film
it('leaves the source to the film until it is open, also for the next film in the same player', async () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  containers.push(container)
  // without the normalizer, whose analysis reads through `thumbnailRead` too
  const { normalizerWorkletUrl: _, ...assets } = playerAssets
  const film = async (url: string) => {
    const bytes = await (await fetch(url)).arrayBuffer()
    const { promise: answered, resolve: answer } = Promise.withResolvers<void>()
    const slice = async (offset: number, size: number) => bytes.slice(offset, offset + size)
    const read = vi.fn(async (offset: number, size: number) => {
      await answered
      return slice(offset, size)
    })
    const thumbnailRead = vi.fn(slice)
    return { answer, thumbnailRead, player: <MediaPlayer {...assets} size={bytes.byteLength} read={read} thumbnailRead={thumbnailRead} />, read }
  }
  const [first, second] = [await film('/test-video.mkv'), await film('/step-tone.mkv')]
  const screen = await render(first.player, { container })
  for (const { read, thumbnailRead, answer, player } of [first, second]) {
    await screen.rerender(player)
    await expect.poll(() => read.mock.calls.length).toBeGreaterThan(0)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(thumbnailRead).not.toHaveBeenCalled()
    answer()
    await expect.poll(() => thumbnailRead.mock.calls.length).toBeGreaterThan(0)
  }
})
