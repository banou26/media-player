import { afterEach, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import { usePlayer } from '../../../src/lib/react/player'
import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'

// without the normalizer, whose analysis reads through `thumbnailRead` too
const { normalizerWorkletUrl: _, ...assets } = playerAssets

const containers: HTMLElement[] = []
afterEach(() => { for (const container of containers.splice(0)) container.remove() })

const mountIn = () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  containers.push(container)
  return container
}

// a server can answer one request at a time, and a slow line carries one film
it('leaves the source to the film until it is open, also for the next film in the same player', async () => {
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
  const screen = await render(first.player, { container: mountIn() })
  for (const { read, thumbnailRead, answer, player } of [first, second]) {
    await screen.rerender(player)
    await expect.poll(() => read.mock.calls.length).toBeGreaterThan(0)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(thumbnailRead).not.toHaveBeenCalled()
    answer()
    await expect.poll(() => thumbnailRead.mock.calls.length).toBeGreaterThan(0)
  }
})

it('leaves a slow source to the film while that fills its buffer, but for the preview a person points at', async () => {
  const bytes = await (await fetch('/normalizer-aac.mp4')).arrayBuffer()
  const slice = async (offset: number, size: number) => bytes.slice(offset, offset + size)
  const { promise: rest, resolve: load } = Promise.withResolvers<void>()
  const read = async (offset: number, size: number) => {
    await new Promise((resolve) => setTimeout(resolve, 150))
    if (offset > bytes.byteLength / 4) await rest
    return slice(offset, size)
  }
  const thumbnailRead = vi.fn(slice)
  let made = 0
  const Made = () => {
    made = usePlayer((state) => state.thumbnails)?.filter(({ url }) => url).length ?? 0
    return null
  }
  const { container } = await render(
    <MediaPlayer {...assets} size={bytes.byteLength} bufferSize={65_536} read={read} thumbnailRead={thumbnailRead}><Made /></MediaPlayer>,
    { container: mountIn() },
  )
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 500))
  await expect.poll(() => container.querySelector('video')?.buffered.length).toBe(1)
  await quiet()
  expect(thumbnailRead).not.toHaveBeenCalled()

  const bar = container.querySelector('.progress-bar')!
  const { left, top, width } = bar.getBoundingClientRect()
  bar.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: left + width / 2, clientY: top }))
  await expect.poll(() => made, { timeout: 10_000 }).toBe(1)
  await quiet()
  expect(made).toBe(1)

  load()
  await expect.poll(() => made, { timeout: 20_000 }).toBeGreaterThan(5)
}, 40_000)
