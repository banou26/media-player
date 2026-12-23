import { beforeEach, expect, it } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import { playerAssets } from '../../../src/asset-urls'
import MediaPlayer, { allowAutoplay } from '../../../src/lib'

const bytes = async () => (await fetch('/test-video.mkv')).arrayBuffer()
const boxed = () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 640px; height: 360px;'
  document.body.append(container)
  return { container }
}

// Chromium's own rule, which asks for a press on the page
beforeEach(async () => { await userEvent.click(document.body) })

it('plays film after film on the element of a tap, which a second player leaves alone', async () => {
  const film = await bytes()
  const player = (key: string) => (
    <MediaPlayer key={key} {...playerAssets} size={film.byteLength} read={async (offset, size) => film.slice(offset, offset + size)}
      normalizeVolume={false} autoplay />
  )
  const element = allowAutoplay()
  expect(allowAutoplay()).toBe(element)
  const first = await render(player('one'), boxed())
  const second = await render(player('other'), boxed())
  const videos = () => [first, second].map(({ container }) => container.querySelector('video')!)
  expect(videos()[0]).toBe(element)
  expect(videos()[1]).not.toBe(element)
  await expect.poll(() => videos().every(({ currentTime }) => currentTime > 0), { timeout: 20_000 }).toBe(true)

  element.playbackRate = 2
  const { src } = element
  await first.rerender(player('two'))
  expect(videos()[0]).toBe(element)
  await expect.poll(() => element.src !== src && element.currentTime > 0, { timeout: 20_000 }).toBe(true)
  expect(element.playbackRate).toBe(1)
})

it('leaves the element alone once its player is gone, though the film opens only then', async () => {
  const film = await bytes()
  const { promise: answered, resolve: answer } = Promise.withResolvers<void>()
  const element = allowAutoplay()
  const screen = await render(
    <MediaPlayer {...playerAssets} size={film.byteLength} autoplay
      read={async (offset, size) => { await answered; return film.slice(offset, offset + size) }} />, boxed())
  expect(element.isConnected).toBe(true)
  await screen.unmount()

  element.src = '/test-video.mp4'
  const { src } = element
  answer()
  // long enough for the film to have come in
  await new Promise((resolve) => setTimeout(resolve, 2000))
  expect(element.src).toBe(src)
  expect(element.error).toBeNull()
  element.removeAttribute('src')
  element.load()
})
