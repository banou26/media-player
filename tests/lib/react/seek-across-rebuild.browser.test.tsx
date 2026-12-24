import { expect, it } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'

/** 20 s at 23.976 fps, keyframes at 0 and 10.01 s. */
const FILE = '/frame-step.mkv'
/** 10 s at 60 fps. */
const OTHER_FILE = '/frame-step-60.mkv'
/** A minute at 23.976 fps, keyframes every 10.01 s. */
const LONG_FILE = '/picture-time.mkv'

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

const httpSource = async (file: string) => {
  const size = Number((await fetch(file, { method: 'HEAD' })).headers.get('content-length'))
  expect(size, 'run `node scripts/fixture.mjs` to generate the test media').toBeGreaterThan(0)
  return {
    size,
    read: async (offset: number, length: number) => {
      const end = Math.min(offset + length, size) - 1
      if (end < offset) return new ArrayBuffer(0)
      return (await fetch(file, { headers: { range: `bytes=${offset}-${end}` } })).arrayBuffer()
    },
  }
}

type Source = Awaited<ReturnType<typeof httpSource>> & { seekPrepareBudgetMs?: number }
const player = (source: Source) =>
  <MediaPlayer {...source} bufferSize={16_384} {...playerAssets} normalizeVolume={false} title="Rebuild" />

const mount = async (source: Source) => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 1280px; height: 720px;'
  document.body.append(container)
  const screen = await render(player(source), { container })
  await expect.poll(() => screen.container.querySelector('video')?.readyState ?? 0, { timeout: 60_000 }).toBeGreaterThanOrEqual(2)
  const video = screen.container.querySelector('video')!
  video.muted = true
  const clock = () => screen.container.querySelector('.time')?.textContent ?? ''
  return { screen, video, clock }
}

const seekElement = (video: HTMLVideoElement, time: number) => {
  video.currentTime = time
  return new Promise((done) => video.addEventListener('seeked', done, { once: true }))
}

/** Paused at 8.4 s on a source whose reads from 12 s on wait until `fast()`, so a seek there stays on its way. */
const mountSlow = async (options: { seekPrepareBudgetMs?: number } = {}) => {
  const source = await httpSource(FILE)
  const { promise, resolve: fast } = Promise.withResolvers<void>()
  const read = async (offset: number, length: number) => {
    // the index, read as the film opens, is at the end
    if (offset > source.size * 0.6 && offset < source.size * 0.99) await promise
    return source.read(offset, length)
  }
  const mounted = await mount({ ...source, read, ...options })
  await seekElement(mounted.video, 8.4)
  return { ...mounted, fast }
}

/** `ArrowRight` to 13.4 s, returning while the seek still waits for its data and the element has not moved. */
const seekStillPreparing = async ({ video, clock }: Awaited<ReturnType<typeof mountSlow>>) => {
  await userEvent.keyboard('{ArrowRight}')
  await expect.poll(clock, { timeout: 400, interval: 5 }).toMatch(/^0:13/)
  expect(video.seeking || video.currentTime > 9, 'the seek moved before its data came').toBe(false)
}

it('keeps the seek on its way on the clock while the player rebuilds after the element failed', async () => {
  const { screen, video, clock, fast } = await mountSlow()
  await userEvent.keyboard('{ArrowRight}')
  await expect.poll(() => video.seeking, { timeout: 3000 }).toBe(true)
  const shown: string[] = []
  const observer = new MutationObserver(() => {
    if (clock() !== shown.at(-1)) shown.push(clock())
  })
  observer.observe(screen.container, { subtree: true, childList: true, characterData: true })
  const src = video.src
  fast()
  video.dispatchEvent(new Event('error'))
  try {
    await expect.poll(() => video.src !== src && video.readyState >= 2 && !video.seeking, { timeout: 30_000 }).toBe(true)
  } finally {
    observer.disconnect()
  }
  expect(video.currentTime).toBeCloseTo(13.4, 1)
  expect(shown.filter((text) => text.startsWith('0:00')), `the clock showed ${shown.join(', ')}`).toEqual([])
}, 60_000)

it('lands a seek still waiting for its data when the element fails, once the player has rebuilt', async () => {
  const mounted = await mountSlow()
  const { video, clock, fast } = mounted
  await seekStillPreparing(mounted)
  const src = video.src
  fast()
  video.dispatchEvent(new Event('error'))
  await expect.poll(() => video.src !== src && video.readyState >= 2 && !video.seeking, { timeout: 30_000 }).toBe(true)
  // past the seek's budget, so a move it still made has landed too
  await wait(1000)
  await expect.poll(() => video.seeking, { timeout: 10_000 }).toBe(false)
  expect(video.currentTime).toBeCloseTo(13.4, 1)
  // and off the clock, well inside the 15 s the chrome shows a seek that never lands
  video.currentTime = 2
  await expect.poll(clock, { timeout: 3000 }).toMatch(/^0:02/)
}, 60_000)

it('starts a new media at its beginning, though a seek on the previous one was still waiting for its data', async () => {
  // a budget long enough that the media changes well inside it
  const mounted = await mountSlow({ seekPrepareBudgetMs: 2000 })
  const { screen, video, clock, fast } = mounted
  const next = await httpSource(OTHER_FILE)
  const { promise, resolve: open } = Promise.withResolvers<void>()
  const read = async (offset: number, length: number) => {
    await promise
    return next.read(offset, length)
  }
  const pressed = performance.now()
  await seekStillPreparing(mounted)
  const emptied = new Promise((done) => video.addEventListener('emptied', done, { once: true }))
  await screen.rerender(player({ ...next, read, seekPrepareBudgetMs: 2000 }))
  expect(performance.now() - pressed, 'the new media came after the seek\'s budget').toBeLessThan(2000)
  await emptied
  await expect.poll(clock, { message: 'the clock kept the previous seek' }).toMatch(/^0:00/)
  open()
  await wait(2500 - (performance.now() - pressed))
  fast()
  await expect.poll(() => video.readyState, { timeout: 30_000 }).toBeGreaterThanOrEqual(2)
  expect(video.currentTime, 'the new media went where the previous one was seeking').toBeLessThan(1)
  expect(clock()).toMatch(/^0:00/)
}, 60_000)

it('lets the clock follow playback once a rebuild has carried a seek to the start', async () => {
  const source = await httpSource(LONG_FILE)
  const { promise, resolve: fast } = Promise.withResolvers<void>()
  let slow = false
  const read = async (offset: number, length: number) => {
    if (slow && offset < source.size * 0.25) await promise
    return source.read(offset, length)
  }
  const { screen, video, clock } = await mount({ ...source, read })
  await seekElement(video, 30)
  // the start is evicted once the playhead is 20 s past it, and only then does a seek back there wait for its data
  await expect.poll(() => video.buffered.length && video.buffered.start(0), { timeout: 10_000 }).toBeGreaterThan(5)
  slow = true
  const bar = screen.container.querySelector('.progress-bar .padding')
  expect(bar, 'the seek bar must exist').not.toBeNull()
  for (const type of ['pointerdown', 'pointerup']) {
    bar!.dispatchEvent(new PointerEvent(type, { clientX: 0, bubbles: true, pointerId: 1, pointerType: 'mouse' }))
  }
  await expect.poll(clock, { timeout: 400, interval: 5 }).toMatch(/^0:00/)
  const src = video.src
  fast()
  video.dispatchEvent(new Event('error'))
  await expect.poll(() => video.src !== src && video.readyState >= 2, { timeout: 30_000 }).toBe(true)
  await video.play()
  await expect.poll(() => video.currentTime, { timeout: 10_000 }).toBeGreaterThan(2)
  expect(video.currentTime, 'the seek to the start was lost').toBeLessThan(10)
  await expect.poll(clock, { timeout: 1000 }).toMatch(/^0:0[2-9]/)
}, 60_000)
