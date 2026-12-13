import type { PlayerMedia, TimeRangesLike } from '../../../src/lib/react/media'

import { afterEach, describe, expect, it } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'

type LiveFixture = {
  media: PlayerMedia
  seeks: number[]
  playCalls: () => number
  setTime: (time: number) => void
  setPaused: (paused: boolean) => void
  setSeekable: (ranges: readonly [number, number][]) => void
  setBuffered: (ranges: readonly [number, number][]) => void
  emit: (event: string) => void
}

const makeRanges = (getPairs: () => readonly (readonly [number, number])[]): TimeRangesLike => ({
  get length() { return getPairs().length },
  start: (index) => getPairs()[index]?.[0] ?? 0,
  end: (index) => getPairs()[index]?.[1] ?? 0,
})

const createLiveMedia = ({
  duration = Number.POSITIVE_INFINITY,
  currentTime = 1058,
  paused = false,
  seekable = [[1000, 1060]] as readonly [number, number][],
  buffered = [[1000, 1060]] as readonly [number, number][],
}: {
  duration?: number
  currentTime?: number
  paused?: boolean
  seekable?: readonly [number, number][]
  buffered?: readonly [number, number][]
} = {}): LiveFixture => {
  const target = new EventTarget()
  const seeks: number[] = []
  let _currentTime = currentTime
  let _paused = paused
  let _seeking = false
  let _seekable: readonly [number, number][] = seekable
  let _buffered: readonly [number, number][] = buffered
  let _playCalls = 0

  const media = Object.defineProperties(target, Object.getOwnPropertyDescriptors({
    get duration() { return duration },
    get paused() { return _paused },
    get seeking() { return _seeking },
    get currentTime() { return _currentTime },
    set currentTime(value: number) {
      seeks.push(value)
      _currentTime = value
      _seeking = true
      target.dispatchEvent(new Event('seeking'))
      queueMicrotask(() => {
        _seeking = false
        target.dispatchEvent(new Event('seeked'))
      })
    },
    src: 'live://stream',
    currentSrc: 'live://stream',
    readyState: 4,
    ended: false,
    volume: 1,
    muted: false,
    playbackRate: 1,
    error: null,
    load: () => {},
    play: () => {
      _playCalls++
      _paused = false
      target.dispatchEvent(new Event('play'))
      target.dispatchEvent(new Event('playing'))
      return Promise.resolve()
    },
    pause: () => {
      _paused = true
      target.dispatchEvent(new Event('pause'))
    },
    buffered: makeRanges(() => _buffered),
    seekable: makeRanges(() => _seekable),
  })) as PlayerMedia

  return {
    media,
    seeks,
    playCalls: () => _playCalls,
    setTime: (time) => {
      _currentTime = time
      target.dispatchEvent(new Event('timeupdate'))
    },
    setPaused: (next) => {
      _paused = next
      target.dispatchEvent(new Event(next ? 'pause' : 'play'))
    },
    setSeekable: (ranges) => {
      _seekable = ranges
      target.dispatchEvent(new Event('progress'))
    },
    setBuffered: (ranges) => {
      _buffered = ranges
      target.dispatchEvent(new Event('progress'))
    },
    emit: (name) => {
      target.dispatchEvent(new Event(name))
    },
  }
}

const containers: HTMLElement[] = []
afterEach(() => {
  for (const container of containers.splice(0)) container.remove()
})

const mountPlayer = async (fixture: LiveFixture, language?: string) => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  containers.push(container)
  const screen = await render(<MediaPlayer media={fixture.media} {...language ? { language } : {}} />, { container })
  await expect.poll(() => !!screen.container.querySelector('.progress-bar .padding'), { timeout: 5_000 }).toBe(true)
  return screen
}

const playScaleX = (root: ParentNode): number => {
  const play = root.querySelector('.progress-bar .play') as HTMLElement | null
  const match = /scaleX\(([^)]+)\)/.exec(play?.style.transform ?? '')
  return match ? Number(match[1]) : Number.NaN
}

const pointer = (type: string, clientX: number, clientY: number) =>
  new PointerEvent(type, {
    clientX,
    clientY,
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    button: 0,
    pointerType: 'mouse',
  })

describe('live window controls and seekbar', () => {
  it('pins the live bar at the edge, renders Live instead of Infinity, and seeks inside nonzero windows', async () => {
    const fixture = createLiveMedia({ currentTime: 1058, seekable: [[1000, 1060]], buffered: [[1000, 1045]] })
    const screen = await mountPlayer(fixture)

    const goLive = () => screen.container.querySelector('button.go-live') as HTMLButtonElement
    expect(goLive()).not.toBeNull()
    expect(goLive().textContent?.trim()).toBe('Live')
    expect(goLive().disabled).toBe(true)
    expect(goLive().dataset.liveState).toBe('live')
    expect(screen.container.textContent).not.toContain('Infinity')
    expect(playScaleX(screen.container)).toBe(1)

    // Buffered range [1000, 1045] over [1000, 1060] -> 0.75
    const loaded = screen.container.querySelector('.progress-bar .loaded-part') as HTMLElement
    expect(loaded).not.toBeNull()
    expect(loaded.style.transform).toBe('scaleX(0.75)')

    // Hover at 50% shows -0:30 relative offset
    const progressBar = screen.container.querySelector('.progress-bar') as HTMLElement
    const padding = screen.container.querySelector('.progress-bar .padding') as HTMLElement
    const box = padding.getBoundingClientRect()
    const midX = box.left + box.width * 0.5
    const midY = box.top + box.height / 2
    progressBar.dispatchEvent(pointer('pointermove', midX, midY))
    progressBar.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: midX, clientY: midY }))
    await expect.poll(() => screen.container.querySelector('.cursor-time-value')?.textContent).toBe('-0:30')

    // Click at 50% of [1000, 1060] -> seeks to 1030, NOT 530 or 0
    padding.dispatchEvent(pointer('pointerdown', midX, midY))
    padding.dispatchEvent(pointer('pointerup', midX, midY))
    await expect.poll(() => fixture.seeks.at(-1)).toBeCloseTo(1030, 1)
    expect(goLive().disabled).toBe(false)
    expect(goLive().dataset.liveState).toBe('behind')
    await expect.poll(() => screen.container.querySelector('.time.live-offset')?.textContent).toBe('-0:30')

    // Expanding end updates relative scaleX and behind offset
    fixture.setSeekable([[1000, 1120]])
    await expect.poll(() => playScaleX(screen.container)).toBeCloseTo(0.25, 2)
    await expect.poll(() => screen.container.querySelector('.time.live-offset')?.textContent).toBe('-1:30')
  })

  it('handles empty, zero-width, and disjoint live seekable ranges safely', async () => {
    const empty = createLiveMedia({ currentTime: 500, seekable: [], buffered: [] })
    const emptyScreen = await mountPlayer(empty)
    const emptyBtn = emptyScreen.container.querySelector('button.go-live') as HTMLButtonElement
    expect(emptyBtn.textContent?.trim()).toBe('Live')
    expect(emptyBtn.disabled).toBe(true)
    expect(playScaleX(emptyScreen.container)).toBe(1)

    const emptyPad = emptyScreen.container.querySelector('.progress-bar .padding') as HTMLElement
    const box = emptyPad.getBoundingClientRect()
    emptyPad.dispatchEvent(pointer('pointerdown', box.left + box.width * 0.5, box.top + box.height / 2))
    emptyPad.dispatchEvent(pointer('pointerup', box.left + box.width * 0.5, box.top + box.height / 2))
    await userEvent.keyboard('{ArrowLeft}')
    await userEvent.keyboard('{ArrowRight}')
    expect(empty.seeks).toEqual([])

    const disjoint = createLiveMedia({
      currentTime: 1059,
      seekable: [[10, 40], [1000, 1060]],
      buffered: [[10, 40], [1000, 1060]],
    })
    const disjointScreen = await mountPlayer(disjoint)
    const disjointPad = disjointScreen.container.querySelector('.progress-bar .padding') as HTMLElement
    const dBox = disjointPad.getBoundingClientRect()
    disjointPad.dispatchEvent(pointer('pointerdown', dBox.left + dBox.width * 0.5, dBox.top + dBox.height / 2))
    disjointPad.dispatchEvent(pointer('pointerup', dBox.left + dBox.width * 0.5, dBox.top + dBox.height / 2))
    // Uses latest live range [1000, 1060], never spans gap (40..1000)
    await expect.poll(() => disjoint.seeks.at(-1)).toBeCloseTo(1030, 1)
  })

  it('clamps seeks when the live window expires while dragging', async () => {
    const fixture = createLiveMedia({ currentTime: 1058, seekable: [[1000, 1060]] })
    const screen = await mountPlayer(fixture)
    const padding = screen.container.querySelector('.progress-bar .padding') as HTMLElement
    const box = padding.getBoundingClientRect()
    const y = box.top + box.height / 2

    padding.dispatchEvent(pointer('pointerdown', box.left, y))
    // Window rolls past 1000 while pointer is still held down
    fixture.setSeekable([[1020, 1080]])
    await expect.poll(() => playScaleX(screen.container)).toBe(0)

    padding.dispatchEvent(pointer('pointerup', box.left, y))
    await expect.poll(() => fixture.seeks.at(-1)).toBeCloseTo(1020, 1)
  })

  it('recovers cleanly when the window expires while paused, via ArrowLeft and Play', async () => {
    const fixture = createLiveMedia({
      currentTime: 1005,
      paused: true,
      seekable: [[1000, 1060]],
      buffered: [[1000, 1060]],
    })
    const screen = await mountPlayer(fixture)

    fixture.setSeekable([[1020, 1080]])
    fixture.setBuffered([[1020, 1080]])
    await expect.poll(() => playScaleX(screen.container)).toBe(0)

    await userEvent.keyboard('{ArrowLeft}')
    await expect.poll(() => fixture.seeks.at(-1)).toBe(1020)

    // Move back to expired pre-window position while paused and click Play
    fixture.setTime(1005)
    fixture.setPaused(true)
    const playButton = screen.container.querySelector('button.play') as HTMLButtonElement
    playButton.click()
    await expect.poll(() => fixture.seeks.at(-1)).toBe(1020)
    await expect.poll(() => fixture.playCalls()).toBe(1)
  })

  it('supports keyboard stepping within live bounds and Go live to a safe edge', async () => {
    const fixture = createLiveMedia({
      currentTime: 1002,
      paused: true,
      seekable: [[1000, 1060]],
      buffered: [[1000, 1060]],
    })
    const screen = await mountPlayer(fixture)

    await userEvent.keyboard('{ArrowLeft}')
    await expect.poll(() => fixture.seeks.at(-1)).toBe(1000)

    await userEvent.keyboard('{ArrowRight}')
    await expect.poll(() => fixture.seeks.at(-1)).toBe(1005)

    fixture.setTime(1058)
    await userEvent.keyboard('{ArrowRight}')
    await expect.poll(() => fixture.seeks.at(-1)).toBe(1060)

    fixture.setTime(1025)
    fixture.setPaused(true)
    const goLive = screen.container.querySelector('button.go-live') as HTMLButtonElement
    expect(goLive.disabled).toBe(false)
    goLive.click()

    await expect.poll(() => fixture.seeks.at(-1)).toBeCloseTo(1057.5, 2)
    await expect.poll(() => fixture.playCalls()).toBe(1)
    await expect.poll(() => goLive.disabled).toBe(true)
    expect(goLive.dataset.liveState).toBe('live')
    expect(playScaleX(screen.container)).toBe(1)
  })

  it('preserves ordinary finite VOD bar and arrow behavior and translates live labels', async () => {
    const vod = createLiveMedia({
      duration: 120,
      currentTime: 2,
      paused: true,
      seekable: [[0, 120]],
      buffered: [[0, 120]],
    })
    const vodScreen = await mountPlayer(vod)
    expect(vodScreen.container.querySelector('button.go-live')).toBeNull()
    expect(vodScreen.container.querySelector('.time')?.textContent).toBe('0:02 / 2:00')

    await userEvent.keyboard('{ArrowLeft}')
    await expect.poll(() => vod.seeks.at(-1)).toBe(0)

    const vodPad = vodScreen.container.querySelector('.progress-bar .padding') as HTMLElement
    const box = vodPad.getBoundingClientRect()
    vodPad.dispatchEvent(pointer('pointerdown', box.left + box.width * 0.5, box.top + box.height / 2))
    vodPad.dispatchEvent(pointer('pointerup', box.left + box.width * 0.5, box.top + box.height / 2))
    await expect.poll(() => vod.seeks.at(-1)).toBeCloseTo(60, 1)

    const frLive = createLiveMedia({ currentTime: 1058, seekable: [[1000, 1060]] })
    const frScreen = await mountPlayer(frLive, 'fr')
    await expect.poll(() => frScreen.container.querySelector('button.go-live')?.textContent?.trim()).toBe('En direct')
    expect(frScreen.container.querySelector('button.go-live')?.getAttribute('aria-label')).toBe('Passer au direct')
  })
})
