import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { server, userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'
import { ink, readSurface } from './subtitle-surface.fixture'
import { createFakeRemoteMedia } from './remote-media.fixture'

/**
 * `<` and `>` step one frame back and forward, read off the PICTURE: every frame of the fixture paints its own number,
 * so neither `currentTime` nor `requestVideoFrameCallback`'s `mediaTime` is trusted. Firefox reports the seek's target
 * as `mediaTime`, not the frame's timestamp, so a test that read it would pass while the picture moved by two.
 *
 * 23.976 fps, keyframes at 0 and 10.01 s, B-frames, and a subtitle line from 2.00 to 4.00 s; the second file is the
 * same at 60 fps, keyframes every 4 s.
 */
const FILE = '/frame-step.mkv'
const FPS = 24000 / 1001
const FILE_60 = '/frame-step-60.mkv'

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

const added: Element[] = []
afterEach(() => { for (const element of added.splice(0)) element.remove() })

const sized = (width: number, height: number) => {
  const container = document.createElement('div')
  container.style.cssText = `width: ${width}px; height: ${height}px;`
  document.body.append(container)
  added.push(container)
  return { container }
}

const canvas = document.createElement('canvas')
canvas.width = 64
canvas.height = 36
/** The number the frame on screen paints, taken mod 256 to the one nearest `currentTime`. */
const painted = (video: HTMLVideoElement, fps = FPS) => {
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.drawImage(video, 0, 0, 64, 36)
  const level = (x: number) => {
    const value = context.getImageData(x, 18, 1, 1).data[0]!
    // WebKit on a Mac shows a film's greys a little differently
    const levels = server.browser === 'webkit' ? [14, 33, 50, 66, 82, 97, 110, 124, 138, 152, 165, 178, 191, 204, 216, 229]
      : Array.from({ length: 16 }, (_, i) => 16 + 14 * i)
    return levels.reduce((best, other, i) => (Math.abs(other - value) < Math.abs(levels[best]! - value) ? i : best), 0)
  }
  const n = level(48) * 16 + level(16)
  const near = video.currentTime * fps
  let best = n
  for (let k = -1; k <= 2; k++) if (Math.abs(n + 256 * k - near) < Math.abs(best - near)) best = n + 256 * k
  return best
}

type Source = Awaited<ReturnType<typeof httpSource>> & { bufferSize?: number }
const player = (source: Source) => <MediaPlayer {...source} {...playerAssets} normalizeVolume={false} title="Frame step" />

const mount = async (source?: Source) => {
  const screen = await render(player(source ?? await httpSource(FILE)), sized(1280, 720))
  await expect.poll(() => screen.container.querySelector('video')?.readyState ?? 0, { timeout: 60_000 }).toBeGreaterThanOrEqual(2)
  const video = screen.container.querySelector('video')!
  video.muted = true
  return { screen, video }
}

const seeked = (video: HTMLVideoElement) => new Promise((done) => video.addEventListener('seeked', done, { once: true }))
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
/** Plays until pictures move, which the step reads its place from. On a loaded machine that alone took over 0.8 s. */
const playing = async (video: HTMLVideoElement) => {
  await video.play()
  for (let i = 0; i < 3; i++) await new Promise((done) => video.requestVideoFrameCallback(done))
}

/**
 * Paused on the frame painting `n`, found through the element and not the keys: the remuxed picture runs two frames
 * behind its timeline, so the slot holding `n` is searched for, and how far it sits from `n` is returned.
 */
const land = async (video: HTMLVideoElement, n: number, fps = FPS) => {
  for (let shift = 0; shift < 4; shift++) {
    video.currentTime = (n + shift + 0.5) / fps
    await seeked(video)
    await wait(100)
    if (painted(video, fps) === n) return shift
  }
  throw new Error(`could not land on frame ${n}`)
}

/** Paused after playing the 60 fps file, then handed the 23.976 one on the same element. */
const switched = async () => {
  const { screen, video } = await mount(await httpSource(FILE_60))
  await land(video, 30, 60)
  await video.play()
  await wait(2500)
  video.pause()
  const emptied = new Promise((done) => video.addEventListener('emptied', done, { once: true }))
  await screen.rerender(player(await httpSource(FILE)))
  await emptied
  await expect.poll(() => video.readyState, { timeout: 30_000 }).toBeGreaterThanOrEqual(1)
  return video
}

// Firefox 157 left the last frame before a pause unreported in 13 of 40 pauses (2026-10-22), so there the first step
// after one can land on the frame already shown
const firefox = server.browser === 'firefox'
// and, headless, presented a 60 fps file at about 24 frames a second, 2 or 3 apart, so it learns no frame length from
// one (2026-10-23)
const learnsAt60 = !firefox

/** A player on a fake 60 fps media whose frames the test presents: `present(gap)` shows the frame `gap` on. */
const presenting = async (fps = 60) => {
  const media = createFakeRemoteMedia()
  const callbacks = new Map<number, VideoFrameRequestCallback>()
  let handles = 0
  Object.assign(media, {
    requestVideoFrameCallback: (callback: VideoFrameRequestCallback) => { callbacks.set(++handles, callback); return handles },
    cancelVideoFrameCallback: (handle: number) => { callbacks.delete(handle) },
  })
  const screen = await render(<MediaPlayer media={media} />, sized(480, 270))
  await userEvent.click(screen.container.querySelector('.video')!)
  expect(media.paused).toBe(false)
  let frame = 0
  let presentedFrames = 0
  const present = (gap: number) => {
    frame += gap
    const due = [...callbacks.values()]
    callbacks.clear()
    for (const callback of due) callback(performance.now(), { mediaTime: frame / fps, presentedFrames: presentedFrames++ } as VideoFrameCallbackMetadata)
    return frame
  }
  return { media, present, unmount: () => screen.unmount() }
}

const bufferedTo = (video: HTMLVideoElement) => video.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0

describe('frame step on < and >', () => {
  it('steps the picture one frame forward on > and one back on <, while paused', async () => {
    const { video } = await mount()
    await land(video, 100)
    for (const [key, expected] of [['>', 101], ['>', 102], ['<', 101], ['<', 100], ['<', 99]] as const) {
      await userEvent.keyboard(key)
      await expect.poll(() => painted(video), { timeout: 3000 }).toBe(expected)
      // and it stays there: a second frame would mean the step moved by two
      await wait(150)
      expect(painted(video)).toBe(expected)
    }
    expect(video.paused).toBe(true)
  })

  it('moves two frames on two presses that come before the first step has landed', async () => {
    const { video } = await mount()
    await land(video, 100)
    // the first seek after a pause from playing took 1 to 1.4 s to land on anime.fkn.app's 720p webm (Chrome,
    // 2026-10-23): a press while one is on its way waits for it
    await userEvent.keyboard('>>')
    await expect.poll(() => painted(video), { timeout: 3000 }).toBe(102)
    await wait(300)
    expect(painted(video)).toBe(102)
    await userEvent.keyboard('<<')
    await expect.poll(() => painted(video), { timeout: 3000 }).toBe(100)
  })

  it('shows every frame on the way while a key is held', async () => {
    const { video } = await mount()
    await expect.poll(() => bufferedTo(video), { timeout: 30_000 }).toBeGreaterThan(19)
    // counted by the browser, not sampled by the page: a press waiting behind a step starts its own as the first lands,
    // and in a full Chrome suite frame 227 was presented and gone again before the page's next 5 ms tick or frame
    // callback (1 run in 20, 2026-11-20)
    let presented = 0
    let seen = -1
    let counting = true
    const count = (_: number, frame: VideoFrameCallbackMetadata) => {
      presented = frame.presentedFrames
      seen = painted(video)
      if (counting) video.requestVideoFrameCallback(count)
    }
    video.requestVideoFrameCallback(count)
    await land(video, 225)
    await expect.poll(() => seen).toBe(225)
    const from = presented
    try {
      // repeats faster than a step decodes at the end of a GOP, up to short of the keyframe at 240: on GitHub's runners
      // as few as two steps landed in 1.5 s in Firefox, so the press runs to a frame, not for a time
      const start = performance.now()
      while (performance.now() - start < 20_000 && painted(video) < 236) await userEvent.keyboard('>')
      await wait(1000)
      await expect.poll(() => seen).toBe(painted(video))
    } finally {
      counting = false
    }
    const moved = seen - 225
    expect(moved).toBeGreaterThan(3)
    // a step that moved two frames, or a frame never presented, leaves fewer frames presented than moved
    expect(presented - from, `frames presented while the picture moved ${moved}`).toBe(moved)
  }, 45_000)

  it('pauses a playing video and steps from the frame it shows', async () => {
    const { video } = await mount()
    await land(video, 60)
    await video.play()
    await wait(900)
    await userEvent.keyboard('>')
    await expect.poll(() => video.paused, { timeout: 2000 }).toBe(true)
    await wait(600)
    const after = painted(video)
    await userEvent.keyboard('<')
    await expect.poll(() => painted(video), { timeout: 3000 }).toBe(after - 1)
  })

  it.skipIf(firefox)('after the viewer pauses, > shows the frame after the one on screen', async () => {
    const { video } = await mount()
    await land(video, 60)
    for (let round = 0; round < 5; round++) {
      await playing(video)
      await wait(700 + round * 37)
      await userEvent.keyboard('k')
      await expect.poll(() => video.paused, { timeout: 2000 }).toBe(true)
      await wait(400)
      const shown = painted(video)
      await userEvent.keyboard('>')
      await expect.poll(() => painted(video), { timeout: 3000 }).toBe(shown + 1)
      await userEvent.keyboard('<')
      await expect.poll(() => painted(video), { timeout: 3000 }).toBe(shown)
    }
  })

  it.skipIf(firefox)('after the viewer pauses, < shows the frame before the one on screen', async () => {
    const { video } = await mount()
    await land(video, 60)
    for (let round = 0; round < 5; round++) {
      await playing(video)
      await wait(700 + round * 37)
      await userEvent.keyboard('k')
      await expect.poll(() => video.paused, { timeout: 2000 }).toBe(true)
      await wait(400)
      const shown = painted(video)
      await userEvent.keyboard('<')
      await expect.poll(() => painted(video), { timeout: 3000 }).toBe(shown - 1)
      await userEvent.keyboard('>')
      await expect.poll(() => painted(video), { timeout: 3000 }).toBe(shown)
    }
  })

  it.skipIf(firefox).each([['>', 1], ['<', -1]] as const)('steps with %s from the frame on screen, though the browser reported none of the last ones', async (key, direction) => {
    const { video } = await mount()
    await land(video, 60)
    await playing(video)
    // as on a busy machine, where Chrome learned of the request only once the frames before the pause were shown
    video.requestVideoFrameCallback = () => 0
    await wait(400)
    await userEvent.keyboard('k')
    await expect.poll(() => video.paused, { timeout: 2000 }).toBe(true)
    await wait(400)
    const shown = painted(video)
    await userEvent.keyboard(key)
    await expect.poll(() => painted(video), { timeout: 3000 }).toBe(shown + direction)
  })

  it.skipIf(firefox)('after a seek while playing and a pause, > shows the frame after the one on screen', async () => {
    const { video } = await mount()
    await land(video, 60)
    await video.play()
    for (let round = 0; round < 5; round++) {
      video.currentTime = (100.5 + round * 25) / FPS
      await seeked(video)
      await wait(700 + round * 37)
      await userEvent.keyboard('k')
      await expect.poll(() => video.paused, { timeout: 2000 }).toBe(true)
      await wait(400)
      const shown = painted(video)
      await userEvent.keyboard('>')
      await expect.poll(() => painted(video), { timeout: 3000 }).toBe(shown + 1)
      await userEvent.keyboard('<')
      await expect.poll(() => painted(video), { timeout: 3000 }).toBe(shown)
      await video.play()
    }
  })

  it('steps from where a seek lands, not from the last frame played', async () => {
    const { video } = await mount()
    await land(video, 60)
    await video.play()
    await wait(700)
    video.pause()
    await wait(300)
    // the key comes while the seek is still landing, before any frame of it is reported
    video.currentTime = 300.5 / FPS
    await userEvent.keyboard('>')
    await wait(1500)
    const stepped = painted(video)
    video.currentTime = 300.5 / FPS
    await seeked(video)
    await wait(200)
    expect(stepped).toBe(painted(video) + 1)
  })

  it.each([['forward', '>', 1], ['back', '<', -1]] as const)('steps %s from a seek the element has not yet fired seeking for', async (_, key, direction) => {
    const { video } = await mount()
    video.currentTime = 60.5 / FPS
    await seeked(video)
    await video.play()
    await expect.poll(() => video.currentTime * FPS, { timeout: 10_000 }).toBeGreaterThan(75)
    video.pause()
    video.currentTime = 300.5 / FPS
    // in the same task, so before the queued seeking: on a loaded CPU, Firefox 153 handled a typed > there and stepped
    // from the last frame played (2026-11-20)
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    await expect.poll(() => video.currentTime * FPS, { timeout: 3000 }).toBeCloseTo(300.5 + direction, 1)
  })

  it('steps from where a seek still waiting for its data is going', async () => {
    const source = await httpSource(FILE)
    // every read from 12 s on takes 3 s, and a small buffer keeps them from being made ahead of the seek
    const read = async (offset: number, length: number) => {
      if (offset > source.size * 0.6) await wait(3000)
      return source.read(offset, length)
    }
    const { video } = await mount({ ...source, read, bufferSize: 16_384 })
    video.currentTime = 200.5 / FPS
    await seeked(video)
    const from = video.currentTime
    // taken before the player's own listener: the step's seek cancels the arrow's read, and the arrow then moves at once
    let stepFrom = 0
    const record = (event: KeyboardEvent) => { if (event.key === '>') stepFrom = video.currentTime }
    window.addEventListener('keydown', record, true)
    try {
      await userEvent.keyboard('{ArrowRight}>')
    } finally {
      window.removeEventListener('keydown', record, true)
    }
    expect(stepFrom, 'the arrow seek did not wait for its data').toBeLessThan(from + 1)
    await expect.poll(() => video.currentTime, { timeout: 3000 }).toBeCloseTo(from + 5 + 1 / FPS, 3)
  }, 30_000)

  it('steps on a new media from its own position', async () => {
    const video = await switched()
    await userEvent.keyboard('>')
    await wait(1500)
    expect(video.currentTime, 'stepped from where the previous media was paused').toBeLessThan(1)
  })

  it.runIf(learnsAt60)('learns the frame length of a new media', async () => {
    const video = await switched()
    // too short a play for its frames to outnumber the previous media's
    await land(video, 20)
    await video.play()
    await wait(500)
    video.pause()
    await land(video, 100)
    for (let n = 101; n <= 105; n++) {
      await userEvent.keyboard('>')
      await expect.poll(() => painted(video), { timeout: 3000 }).toBe(n)
      await wait(150)
    }
  })

  it.runIf(learnsAt60)('moves one frame a step after playing faster than 1x', async () => {
    const { video } = await mount(await httpSource(FILE_60))
    await land(video, 30, 60)
    await video.play()
    await wait(1500)
    // at 2x a 60 Hz display presents every other frame of a 60 fps file
    video.playbackRate = 2
    await wait(2500)
    video.pause()
    await land(video, 100, 60)
    for (let n = 101; n <= 108; n++) {
      await userEvent.keyboard('>')
      await expect.poll(() => painted(video, 60), { timeout: 3000 }).toBe(n)
      await wait(150)
    }
  })

  it('steps one frame on a 60 fps file before it has been played', async () => {
    const { video } = await mount(await httpSource(FILE_60))
    await land(video, 100, 60)
    await userEvent.keyboard('>')
    await expect.poll(() => painted(video, 60), { timeout: 3000 }).toBe(101)
    await wait(150)
    await userEvent.keyboard('<')
    await expect.poll(() => painted(video, 60), { timeout: 3000 }).toBe(100)
  })

  it('learns the frame length from the shortest gaps, though the display dropped most of the frames played', async () => {
    const { media, present } = await presenting()
    // in frames, the gaps Chrome 156 presented on one loaded CPU in a run that stepped two frames with the frame read a
    // fifth of the way up (2026-11-20)
    let frame = present(0)
    for (const gap of [2, 3, 2, 2, 5, 1, 3, 4, 3, 2, 3, 3, 1, 3]) frame = present(gap)
    media.pause()
    await userEvent.keyboard('>')
    // the middle of the frame after the last one played
    await expect.poll(() => media.currentTime * 60, { timeout: 1000 }).toBeCloseTo(frame + 1.5, 1)
  })

  it('learns the frame length when heavy frame drops leave fewer than 10% or zero 1-frame gaps, stepping both ways after pause', async () => {
    {
      const { media, present, unmount } = await presenting(FPS)
      let frame = present(0)
      for (const gap of [2, 3, 2, 2, 3, 2, 3]) frame = present(gap)
      media.pause()
      await userEvent.keyboard('>')
      await expect.poll(() => media.currentTime * FPS, { timeout: 1000 }).toBeCloseTo(frame + 1.5, 1)
      await unmount()
    }
    {
      const { media, present, unmount } = await presenting(FPS)
      let frame = present(0)
      for (const gap of [2, 3, 2, 2, 3, 2, 3]) frame = present(gap)
      media.pause()
      await userEvent.keyboard('<')
      await expect.poll(() => media.currentTime * FPS, { timeout: 1000 }).toBeCloseTo(frame - 0.5, 1)
      await unmount()
    }
    {
      const { media, present, unmount } = await presenting(60)
      let frame = present(0)
      for (const gap of [3, 4, 7, 3, 5, 3, 3, 4, 3, 4, 3]) frame = present(gap)
      media.pause()
      await userEvent.keyboard('>')
      await expect.poll(() => media.currentTime * 60, { timeout: 1000 }).toBeCloseTo(frame + 1.5, 1)
      await unmount()
    }
  })

  it('learns the frame length only from playing at up to 1x', async () => {
    const { media, present } = await presenting()
    let frame = present(0)
    for (let i = 0; i < 6; i++) frame = present(1)
    // at 2x a 60 Hz display presents every other frame of a 60 fps file
    media.playbackRate = 2
    for (let i = 0; i < 54; i++) frame = present(2)
    media.pause()
    await userEvent.keyboard('>')
    await expect.poll(() => media.currentTime * 60, { timeout: 1000 }).toBeCloseTo(frame + 1.5, 1)
  })

  it('waits for a step that is slow to land before the next, so the frame between shows', async () => {
    const media = createFakeRemoteMedia()
    Object.assign(media, { requestVideoFrameCallback: () => 0, cancelVideoFrameCallback: () => {} })
    const screen = await render(<MediaPlayer media={media} />, sized(480, 270))
    await userEvent.click(screen.container.querySelector('.video')!)
    media.pause()
    media.currentTime = 10
    await userEvent.keyboard('>>')
    const first = media.currentTime
    expect(first).toBeCloseTo(10 + 1 / FPS, 6)
    // longer than the 1.96 s a step at the end of a GOP took to land in Firefox 157 on one loaded CPU (2026-11-20)
    await wait(2500)
    expect(media.currentTime, 'the second step went before the first landed').toBe(first)
    media.dispatchEvent(new Event('seeked'))
    await expect.poll(() => media.currentTime, { timeout: 1000 }).toBeCloseTo(10 + 2 / FPS, 6)
  })

  it('drops a press still waiting when the player goes away', async () => {
    const media = createFakeRemoteMedia()
    Object.assign(media, { requestVideoFrameCallback: () => 0, cancelVideoFrameCallback: () => {} })
    const screen = await render(<MediaPlayer media={media} />, sized(480, 270))
    await userEvent.click(screen.container.querySelector('.video')!)
    media.pause()
    await userEvent.keyboard('>>')
    const stepped = media.currentTime
    await screen.unmount()
    const rejected: unknown[] = []
    const record = (event: PromiseRejectionEvent) => { rejected.push(event.reason); event.preventDefault() }
    window.addEventListener('unhandledrejection', record)
    try {
      media.dispatchEvent(new Event('seeked'))
      await wait(200)
    } finally {
      window.removeEventListener('unhandledrejection', record)
    }
    expect(rejected).toEqual([])
    expect(media.currentTime).toBe(stepped)
  })

  it('drops a step pausing the video when the player goes away', async () => {
    const media = createFakeRemoteMedia()
    Object.assign(media, { requestVideoFrameCallback: () => 0, cancelVideoFrameCallback: () => {} })
    const screen = await render(<MediaPlayer media={media} />, sized(480, 270))
    await userEvent.click(screen.container.querySelector('.video')!)
    expect(media.paused).toBe(false)
    const rejected: unknown[] = []
    const record = (event: PromiseRejectionEvent) => { rejected.push(event.reason); event.preventDefault() }
    window.addEventListener('unhandledrejection', record)
    try {
      // dispatched rather than typed, so the unmount comes inside the 100 ms the step waits for the paused frame
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '>', bubbles: true, cancelable: true }))
      expect(media.paused, 'the step did not start').toBe(true)
      await screen.unmount()
      await wait(300)
    } finally {
      window.removeEventListener('unhandledrejection', record)
    }
    expect(rejected).toEqual([])
    expect(media.currentTime).toBe(0)
  })

  it('ends a step still landing when a new media comes, and drops the press waiting for it', async () => {
    const media = createFakeRemoteMedia()
    Object.assign(media, { requestVideoFrameCallback: () => 0, cancelVideoFrameCallback: () => {} })
    const screen = await render(<MediaPlayer media={media} />, sized(480, 270))
    await userEvent.click(screen.container.querySelector('.video')!)
    media.pause()
    media.currentTime = 10
    await userEvent.keyboard('>>')
    expect(media.currentTime).toBeCloseTo(10 + 1 / FPS, 6)
    // a new media on the element: its load empties it and ends the seek with no seeked
    Object.assign(media, { currentTime: 0, readyState: 0 })
    media.dispatchEvent(new Event('emptied'))
    await wait(200)
    expect(media.currentTime, 'a press for the previous media stepped the new one').toBe(0)
    media.readyState = 4
    await userEvent.keyboard('>')
    await expect.poll(() => media.currentTime, { timeout: 1000 }).toBeCloseTo(1 / FPS, 6)
  })

  it('steps a new media from its own position, though a step on the previous one was still landing', async () => {
    const source = await httpSource(FILE)
    // every read from 12 s on takes 6 s, so the seeks there are still on their way when the media changes
    const read = async (offset: number, length: number) => {
      if (offset > source.size * 0.6) await wait(6000)
      return source.read(offset, length)
    }
    const { screen, video } = await mount({ ...source, read, bufferSize: 16_384 })
    video.currentTime = 200.5 / FPS
    await seeked(video)
    const from = video.currentTime
    await userEvent.keyboard('{ArrowRight}>')
    await expect.poll(() => video.currentTime, { timeout: 3000 }).toBeCloseTo(from + 5 + 1 / FPS, 3)
    expect(video.seeking, 'the step landed before the media changed').toBe(true)
    const emptied = new Promise((done) => video.addEventListener('emptied', done, { once: true }))
    await screen.rerender(player(await httpSource(FILE_60)))
    await emptied
    await expect.poll(() => video.readyState, { timeout: 30_000 }).toBeGreaterThanOrEqual(2)
    expect(screen.container.querySelector('.time')!.textContent, 'the clock shows the previous media\'s seek').toMatch(/^0:00/)
    await userEvent.keyboard('>')
    await expect.poll(() => video.currentTime, { timeout: 3000 }).toBeCloseTo(1 / 60, 3)
  }, 30_000)

  it('ignores a press while the player rebuilds after the element failed, rather than stepping from 0', async () => {
    const source = await httpSource(FILE)
    // the rebuild's reads wait for the press: unheld, the element was empty for as little as 76 ms (Chrome 156,
    // 2026-11-20)
    let held = Promise.resolve()
    const read = async (offset: number, length: number) => {
      await held
      return source.read(offset, length)
    }
    const { video } = await mount({ ...source, read })
    // a seek and not land(): this test reads the time, not the picture, and Firefox 153 showed frame 199 at frame 200's
    // time and 200 at none in 8 of 12 runs on two loaded CPUs, after this seek re-read its GOP (2026-11-20)
    video.currentTime = 200.5 / FPS
    await seeked(video)
    const { currentTime, src } = video
    let release = () => {}
    held = new Promise((done) => { release = done })
    video.dispatchEvent(new Event('error'))
    await expect.poll(() => video.readyState, { timeout: 3000, interval: 5 }).toBe(0)
    await userEvent.keyboard('>')
    expect(video.readyState, 'the element had its media back before the press').toBe(0)
    release()
    await expect.poll(() => video.src !== src && video.readyState >= 2 && !video.seeking, { timeout: 30_000 }).toBe(true)
    await wait(1000)
    expect(video.currentTime).toBeCloseTo(currentTime, 3)
  }, 30_000)

  it('moves one frame a step through a run of steps, with the frame length learned while playing', async () => {
    const { video } = await mount()
    await land(video, 20)
    await video.play()
    await wait(1500)
    video.pause()
    // near the end of a frame, where a length a fraction of a millisecond long carries a step over two frames in
    // about 15 steps
    const shift = await land(video, 100)
    video.currentTime = (100 + shift + 0.9) / FPS
    await seeked(video)
    await wait(100)
    expect(painted(video)).toBe(100)
    // each step waits for its picture, so the test took 13 to 23 s in Firefox 157 on two loaded CPUs, and up to 10.4 s
    // on GitHub's runners (2026-11-20)
    for (let n = 101; n <= 120; n++) {
      await userEvent.keyboard('>')
      await expect.poll(() => painted(video), { timeout: 3000 }).toBe(n)
      await wait(150)
    }
  }, 30_000)

  it('steps back across a keyframe into the previous GOP', async () => {
    const { video } = await mount()
    // with the previous GOP read: right after a seek that moved the reader to this keyframe, the frames just before it
    // were never read, and Chrome shows the keyframe's picture there
    await expect.poll(() => bufferedTo(video), { timeout: 30_000 }).toBeGreaterThan(19)
    await land(video, 241)
    await userEvent.keyboard('<')
    await expect.poll(() => painted(video), { timeout: 3000 }).toBe(240)
    await userEvent.keyboard('<')
    await expect.poll(() => painted(video), { timeout: 5000 }).toBe(239)
  })

  // A seek whose target has under 3 s of buffered runway makes the remuxer re-read the GOP in ~1 s fragments. Cutting
  // those fragments mid-reorder-group let adjacent fragments overlap in presentation time, so Firefox MSE evicted the
  // boundary frame and stepping through showed its neighbour twice and skipped it.
  it('steps through every frame after a seek re-reads a B-frame GOP in short fragments', async () => {
    const source = await httpSource(FILE)
    let held = true
    const waiters: (() => void)[] = []
    const read = async (offset: number, length: number) => {
      if (held && offset > source.size * 0.75 && offset < source.size * 0.99) {
        await new Promise<void>((done) => waiters.push(done))
      }
      return source.read(offset, length)
    }
    const { video } = await mount({ ...source, read, bufferSize: 32_768 })
    await expect.poll(() => bufferedTo(video), { timeout: 30_000 }).toBeGreaterThan(8.5)
    expect(bufferedTo(video)).toBeLessThan(10.5)

    // < 3 s of runway triggers a remuxer re-read of GOP 0 in ~1 s length-cut fragments
    video.currentTime = 200.5 / FPS
    await seeked(video)
    held = false
    while (waiters.length) waiters.pop()?.()
    await expect.poll(() => bufferedTo(video), { timeout: 30_000 }).toBeGreaterThan(19)

    await land(video, 197)
    for (let n = 198; n <= 210; n++) {
      await userEvent.keyboard('>')
      await expect.poll(() => painted(video), { timeout: 3000 }).toBe(n)
    }
  }, 45_000)

  it('redraws the subtitles for the frame it lands on', async () => {
    const { screen, video } = await mount()
    const surface = () => screen.container.querySelector('canvas')
    // read only once the renderer has sized its surface to the player, 0.2 to 0.9 s after it loaded on one loaded CPU:
    // read while still the canvas's default 300 by 150, its worker starting, the copy held Firefox 153's page for 10 s
    // in 6 of 20 runs (2026-11-20)
    await expect.poll(() => surface()?.width, { timeout: 5000 }).toBe(1280)
    const lineShown = () => {
      const read = readSurface(surface()!)
      return read ? !!ink(read) : false
    }
    // the line starts at 2.00 s: frame 47 of the timeline runs from 1.960 s, frame 48 from 2.002 s
    video.currentTime = 47.5 / FPS
    await seeked(video)
    await expect.poll(lineShown, { timeout: 3000 }).toBe(false)
    await userEvent.keyboard('>')
    await expect.poll(lineShown, { timeout: 3000 }).toBe(true)
    await userEvent.keyboard('<')
    await expect.poll(lineShown, { timeout: 3000 }).toBe(false)
  })

  it('leaves Ctrl, Cmd and Alt shortcuts to the browser', async () => {
    const media = createFakeRemoteMedia()
    await render(<MediaPlayer media={media} />, sized(480, 270))
    const seen: KeyboardEvent[] = []
    const record = (event: KeyboardEvent) => { seen.push(event) }
    window.addEventListener('keydown', record)
    const pressed = async (keys: string, key: string) => {
      seen.length = 0
      await userEvent.keyboard(keys)
      return seen.find((event) => event.key === key)?.defaultPrevented
    }
    // Windows reports AltGr as Ctrl and Alt, and some layouts type < and > with it
    const altGraph = (modifierAltGraph: boolean) => {
      const event = new KeyboardEvent('keydown', { key: 'm', ctrlKey: true, altKey: true, modifierAltGraph, bubbles: true, cancelable: true })
      document.body.dispatchEvent(event)
      return event.defaultPrevented
    }
    try {
      expect(await pressed('{Control>}f{/Control}', 'f'), 'Ctrl+F was taken from the browser').toBe(false)
      expect(await pressed('{Alt>}{ArrowLeft}{/Alt}', 'ArrowLeft'), 'Alt+Left was taken from the browser').toBe(false)
      expect(await pressed('{Meta>}{ArrowRight}{/Meta}', 'ArrowRight'), 'Cmd+Right was taken from the browser').toBe(false)
      expect(altGraph(false), 'Ctrl+Alt+M was taken from the browser').toBe(false)
      expect(altGraph(true), 'a key typed with AltGr was left to the browser').toBe(true)
    } finally {
      window.removeEventListener('keydown', record)
    }
  })

  it('does nothing on a media whose frames this document cannot see', async () => {
    const media = createFakeRemoteMedia()
    const screen = await render(<MediaPlayer media={media} />, sized(480, 270))
    await userEvent.click(screen.container.querySelector('.video')!)
    media.pause()
    media.advanceTo(60)
    for (const key of ['>', '<']) {
      await userEvent.keyboard(key)
      expect(media.currentTime, `${key} moved a media whose frames are not seen`).toBe(60)
    }
    expect(media.paused).toBe(true)
  })

  it('asks the host for the step on a media whose frames this document cannot see', async () => {
    const media = createFakeRemoteMedia()
    const asked: number[] = []
    const landings: (() => void)[] = []
    const stepFrame = (direction: 1 | -1) => {
      asked.push(direction)
      return new Promise<void>((done) => { landings.push(done) })
    }
    const screen = await render(<MediaPlayer media={media} stepFrame={stepFrame} />, sized(480, 270))
    await userEvent.click(screen.container.querySelector('.video')!)
    await userEvent.keyboard('>')
    expect(asked).toEqual([1])
    // two presses while the host's step is on its way: one waits for it, the other is dropped
    await userEvent.keyboard('>>')
    expect(asked, 'a press was sent before the step landed').toEqual([1])
    landings[0]!()
    await expect.poll(() => asked, { timeout: 1000 }).toEqual([1, 1])
    landings[1]!()
    await wait(0)
    await userEvent.keyboard('<')
    expect(asked).toEqual([1, 1, -1])
  })

  it('asks the host step of the latest render, passed after the media, and none once it is withdrawn', async () => {
    const media = createFakeRemoteMedia()
    const asked: string[] = []
    const player = (host?: string) => (
      <MediaPlayer media={media} stepFrame={host ? async () => { asked.push(host) } : undefined} />
    )
    const screen = await render(player(), sized(480, 270))
    await userEvent.click(screen.container.querySelector('.video')!)
    const seen: KeyboardEvent[] = []
    const record = (event: KeyboardEvent) => { seen.push(event) }
    window.addEventListener('keydown', record)
    const taken = async () => {
      seen.length = 0
      await userEvent.keyboard('>')
      await wait(0)
      return seen.find((event) => event.key === '>')?.defaultPrevented
    }
    try {
      await screen.rerender(player('first'))
      expect(await taken(), 'a host step passed after the media was not offered').toBe(true)
      expect(asked).toEqual(['first'])
      // inline, so a new function on every render
      await screen.rerender(player('second'))
      await taken()
      expect(asked, 'an earlier render\'s host step was asked').toEqual(['first', 'second'])
      await screen.rerender(player())
      expect(await taken(), 'a withdrawn host step still took the key').toBe(false)
      expect(asked).toEqual(['first', 'second'])
    } finally {
      window.removeEventListener('keydown', record)
    }
  })

  it('logs a host step that rejects, and asks the host again on the next key', async () => {
    const media = createFakeRemoteMedia()
    const failure = new Error('the page refused the step')
    let asked = 0
    const stepFrame = async () => { asked++; throw failure }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const screen = await render(<MediaPlayer media={media} stepFrame={stepFrame} />, sized(480, 270))
      await userEvent.click(screen.container.querySelector('.video')!)
      await userEvent.keyboard('>')
      await expect.poll(() => warn.mock.calls.some((call) => call.includes(failure))).toBe(true)
      await userEvent.keyboard('<')
      expect(asked).toBe(2)
    } finally {
      warn.mockRestore()
    }
  })
})
