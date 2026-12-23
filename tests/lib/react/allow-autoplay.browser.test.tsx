import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'
import { Suspense, use, useLayoutEffect, useRef } from 'react'
import { render } from 'vitest-browser-react'

import { playerAssets } from '../../../src/asset-urls'
import MediaPlayer, { allowAutoplay } from '../../../src/lib'
import { forget } from '../../../src/lib/engine/autoplay'

const bytes = async () => (await fetch('/test-video.mkv')).arrayBuffer()
const sourceOf = (film: ArrayBuffer) =>
  ({ size: film.byteLength, read: async (offset: number, size: number) => film.slice(offset, offset + size) })
const player = (key: string, source: Partial<ReturnType<typeof sourceOf>> = {}) =>
  <MediaPlayer key={key} {...playerAssets} {...source as ReturnType<typeof sourceOf>} normalizeVolume={false} autoplay />
const boxed = () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 640px; height: 360px;'
  document.body.append(container)
  return { container }
}

// Chromium's own rule, which asks for a press on the page
beforeEach(async () => { await userEvent.click(document.body) })
afterEach(() => { vi.restoreAllMocks() })

it('plays film after film on the element of a tap, which a second player leaves alone', async () => {
  const source = sourceOf(await bytes())
  const element = allowAutoplay()
  expect(allowAutoplay()).toBe(element)
  const first = await render(player('one', source), boxed())
  const second = await render(player('other', source), boxed())
  const videos = () => [first, second].map(({ container }) => container.querySelector('video')!)
  expect(videos()[0]).toBe(element)
  expect(videos()[1]).not.toBe(element)
  await expect.poll(() => videos().every(({ currentTime }) => currentTime > 0), { timeout: 20_000 }).toBe(true)

  // as the browser's own menu does
  Object.assign(element, { playbackRate: 2, loop: true, controls: true })
  const { src } = element
  await first.rerender(player('two', source))
  expect(videos()[0]).toBe(element)
  await expect.poll(() => element.src !== src && element.currentTime > 0, { timeout: 20_000 }).toBe(true)
  expect(element).toMatchObject({ playbackRate: 1, loop: false, controls: false })
})

it('allows the players in the page that wait for a file, and goes on with the video of the first', async () => {
  forget(allowAutoplay())
  const [first, second] = [await render(player('one'), boxed()), await render(player('other'), boxed())]
  const [video, other] = [first, second].map(({ container }) => container.querySelector('video')!)
  video!.playbackRate = 1.5
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load')
  expect(allowAutoplay()).toBe(video)
  for (const waiting of [video, other]) expect(load.mock.contexts.filter((one) => one === waiting)).toHaveLength(1)

  const source = sourceOf(await bytes())
  await first.rerender(player('one', source))
  await expect.poll(() => video!.currentTime, { timeout: 20_000 }).toBeGreaterThan(0)
  expect(video!.playbackRate).toBe(1.5)
  await first.rerender(player('two', source))
  expect(first.container.querySelector('video')).toBe(video)
})

it('leaves the element alone once its player is gone, though the film opens only then', async () => {
  const { size, read } = sourceOf(await bytes())
  const { promise: answered, resolve: answer } = Promise.withResolvers<void>()
  const element = allowAutoplay()
  const screen = await render(player('one', { size, read: (offset, length) => answered.then(() => read(offset, length)) }), boxed())
  expect(element.isConnected).toBe(true)
  await screen.unmount()

  const ended = vi.spyOn(Worker.prototype, 'terminate')
  const src = vi.spyOn(HTMLMediaElement.prototype, 'src', 'set')
  answer()
  await expect.poll(() => ended.mock.calls.length, { timeout: 20_000 }).toBeGreaterThan(0)
  expect(src).not.toHaveBeenCalled()
  expect(element.hasAttribute('src')).toBe(false)
})

it('leaves its video to a page that plays on it itself from the moment the player goes', async () => {
  const element = allowAutoplay()
  const Page = () => {
    const place = useRef<HTMLElement>(null)
    useLayoutEffect(() => { place.current!.after(allowAutoplay()) }, [])
    return <i ref={place} />
  }
  const { container, rerender } = await render(player('one'), boxed())
  expect(container.querySelector('video')).toBe(element)
  await rerender(<Page />)
  expect(container.querySelector('video')).toBe(element)
})

it('plays on while React hides it for something beside it that loads', async () => {
  const source = sourceOf(await bytes())
  const { promise: loaded, resolve: load } = Promise.withResolvers<void>()
  const Beside = () => {
    use(loaded)
    return <p>beside</p>
  }
  const page = (more: boolean) => (
    <Suspense fallback={<p>loading</p>}>
      {player('one', source)}
      {more && <Beside />}
    </Suspense>
  )
  const { container, rerender } = await render(page(false), boxed())
  const video = container.querySelector('video')!
  const goesOn = async () => {
    const { currentTime } = video
    await expect.poll(() => video.currentTime, { timeout: 20_000 }).toBeGreaterThan(currentTime)
  }
  await goesOn()
  const stops: string[] = []
  for (const type of ['pause', 'emptied']) video.addEventListener(type, () => stops.push(type))
  await rerender(page(true))
  expect(container.textContent).toContain('loading')
  await goesOn()
  load()
  await expect.poll(() => container.textContent).toContain('beside')
  await goesOn()
  expect(container.querySelector('video')).toBe(video)
  expect(stops).toEqual([])
})
