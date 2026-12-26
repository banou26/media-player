import type { SleepTimer } from '../../../src/lib'
import type { FakeRemoteMedia } from './remote-media.fixture'

import { useState } from 'react'
import { page, userEvent } from 'vite-plus/test/browser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { cleanup, render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { mediaPlayer } from '../../../src/lib/remote'
import { playerAssets } from '../../../src/asset-urls'
import { createFakeRemoteMedia } from './remote-media.fixture'

const MINUTE = 60_000
const added: Element[] = []
const reported: (SleepTimer | null)[] = []
// the wall clock and what the timer counts by: everything else runs as ever
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] }) })
afterEach(async () => {
  vi.useRealTimers()
  await page.viewport(1280, 720)
  // a player going away may still report
  await cleanup()
  reported.length = 0
  for (const element of added.splice(0)) element.remove()
})

const box = () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  added.push(container)
  return { container }
}

type Props = Partial<Parameters<typeof MediaPlayer>[0]>

/** What an app does: it keeps what the player reports, and hands it to its next player. */
const Host = ({ timer = null, episode = 0, ...props }: Props & { timer?: SleepTimer | null, episode?: number }) => {
  const [sleepTimer, setSleepTimer] = useState(timer)
  return (
    <MediaPlayer
      key={episode} autoplayNext sleepTimer={sleepTimer}
      onSleepTimerChange={(next) => { reported.push(next); setSleepTimer(next) }}
      {...props as { media: FakeRemoteMedia }}
    />
  )
}
const mount = async (props: Parameters<typeof Host>[0] = {}) => {
  const media = createFakeRemoteMedia()
  const host = (more: typeof props) => <Host media={media} {...props} {...more} />
  const { container: root, rerender, unmount } = await render(host({}), box())
  await expect.poll(() => !!root.querySelector('button.settings'), { timeout: 5_000 }).toBe(true)
  return { root, media, unmount, update: (more: typeof props) => rerender(host({ ...props, ...more })) }
}

const rows = (root: Element) => [...root.querySelectorAll<HTMLElement>('.popover > div')]
const texts = (root: Element) => rows(root).map((row) => row.textContent?.replace('\u00a0', ' '))
const openSettings = (root: Element) => {
  if (!root.querySelector('.popover')) root.querySelector<HTMLElement>('button.settings')!.click()
}
const press = async (root: Element, text: string) => {
  await expect.poll(() => rows(root).some((row) => row.textContent?.startsWith(text)), { timeout: 5_000 }).toBe(true)
  rows(root).find((row) => row.textContent?.startsWith(text))!.click()
}
/** Through the menu, as a viewer does. */
const choose = async (root: Element, choice: string) => {
  openSettings(root)
  await press(root, 'Sleep timer')
  await press(root, choice)
}
const paused = (media: FakeRemoteMedia) => media.calls.filter((call) => call === 'pause').length
/** As an element does at its end. */
const finish = (media: FakeRemoteMedia) => {
  Object.assign(media, { ended: true, paused: true })
  media.dispatchEvent(new Event('pause'))
  media.dispatchEvent(new Event('ended'))
}
const play = (media: FakeRemoteMedia) => {
  media.ended = false
  void media.play()
}

describe('the sleep timer in the settings menu', () => {
  it('is there for a host that keeps it, after the speed, with every choice and the one made', async () => {
    const { root, update } = await mount({ sleepTimer: undefined })
    openSettings(root)
    await expect.poll(() => texts(root)).toEqual(['Autoplay next episode', 'Playback speed(Default)', 'Keyboard shortcuts'])

    await update({ sleepTimer: null })
    await expect.poll(() => texts(root)).toEqual(['Autoplay next episode', 'Playback speed(Default)', 'Sleep timer', 'Keyboard shortcuts'])
    await press(root, 'Sleep timer')
    const choices = ['Sleep timer', 'Off✓', '15 minutes', '30 minutes', '45 minutes', '60 minutes', 'End of this episode']
    await expect.poll(() => texts(root)).toEqual(choices)
    // nothing follows an episode without it
    await update({ sleepTimer: null, autoplayNext: undefined })
    await expect.poll(() => texts(root)).toEqual(choices.slice(0, -1))
  })

  it('shows what is left, minute by minute, and still ticks the choice in the next player', async () => {
    const { root, update } = await mount()
    const now = Date.now()
    await choose(root, '30 minutes')
    expect(reported).toEqual([now + 30 * MINUTE])
    const left = () => texts(root).find((text) => text?.startsWith('Sleep timer'))
    await expect.poll(left).toBe('Sleep timer30 min')
    vi.advanceTimersByTime(MINUTE + 1_000)
    await expect.poll(left).toBe('Sleep timer29 min')

    await update({ episode: 1 })
    openSettings(root)
    await expect.poll(left).toBe('Sleep timer29 min')
    await press(root, 'Sleep timer')
    await expect.poll(() => texts(root)[3]).toBe('30 minutes✓')
    await press(root, 'End of this episode')
    await expect.poll(left).toBe('Sleep timerEnd of this episode')
    await press(root, 'Sleep timer')
    await expect.poll(() => texts(root)[6]).toBe('End of this episode✓')
  })

  it('leaves the number and its unit together beside a long label on a phone', async () => {
    await page.viewport(360, 640)
    const { root } = await mount({ language: 'el', timer: Date.now() + 30 * MINUTE })
    openSettings(root)
    const left = () => rows(root).find((row) => row.textContent?.startsWith('Χρονοδιακόπτης'))?.querySelector('.secondary')
    await expect.poll(() => !!left(), { timeout: 5_000 }).toBe(true)
    expect(left()!.getBoundingClientRect().height).toBeLessThan(20)
  })

  it('is set from the keyboard, with nothing played or paused by it', async () => {
    const { root, media } = await mount()
    root.querySelector<HTMLElement>('button.settings')!.focus()
    await userEvent.keyboard('{Enter}')
    const focused = (text: string) => expect.poll(() => document.activeElement?.textContent).toBe(text)
    await focused('Autoplay next episode')
    await userEvent.keyboard('{Tab}{Tab}{ }')
    await focused('Sleep timer')
    await userEvent.keyboard('{Tab}{Tab}{ }')
    await expect.poll(() => texts(root)[2]).toBe('Sleep timer15 min')
    expect(media.calls).toEqual([])
  })
})

describe('a time to sleep', () => {
  it('pauses once as it passes, is off from then on, and is no trouble to playing on', async () => {
    const { root, media } = await mount()
    play(media)
    await choose(root, '15 minutes')
    vi.advanceTimersByTime(15 * MINUTE - 1_000)
    expect(media.paused).toBe(false)
    vi.advanceTimersByTime(2_000)
    media.advanceTo(900)
    expect([paused(media), media.paused]).toEqual([1, true])
    expect(reported.slice(1)).toEqual([null])

    play(media)
    vi.advanceTimersByTime(60 * MINUTE)
    media.advanceTo(910)
    expect([paused(media), media.paused]).toEqual([1, false])
    expect(reported).toHaveLength(2)
  })

  it('does not come once it is turned off, nor before the later one chosen instead', async () => {
    const { root, media } = await mount()
    play(media)
    await choose(root, '15 minutes')
    await choose(root, 'Off')
    vi.advanceTimersByTime(16 * MINUTE)
    media.advanceTo(100)
    await choose(root, '15 minutes')
    await choose(root, '60 minutes')
    vi.advanceTimersByTime(59 * MINUTE)
    media.advanceTo(200)
    expect(paused(media)).toBe(0)
    vi.advanceTimersByTime(MINUTE)
    expect(paused(media)).toBe(1)
    expect(reported.at(-1)).toBeNull()
  })

  it('is caught by playback itself when the computer slept through it, timers and all', async () => {
    const { root, media } = await mount()
    play(media)
    await choose(root, '15 minutes')
    vi.setSystemTime(Date.now() + 8 * 60 * MINUTE)
    expect(paused(media)).toBe(0)
    media.advanceTo(100)
    media.advanceTo(100.25)
    expect(paused(media)).toBe(1)
    expect(reported.slice(1)).toEqual([null])

    // and one that only starts then
    await choose(root, '15 minutes')
    vi.setSystemTime(Date.now() + 8 * 60 * MINUTE)
    play(media)
    expect([paused(media), media.paused]).toEqual([2, true])
  })

  it('is over as well when the viewer had paused by then', async () => {
    const { root, media } = await mount()
    play(media)
    await choose(root, '15 minutes')
    media.pause()
    vi.advanceTimersByTime(16 * MINUTE)
    expect(reported.slice(1)).toEqual([null])
    play(media)
    vi.advanceTimersByTime(5_000)
    media.advanceTo(100)
    expect(media.paused).toBe(false)
  })

  it('leaves nothing behind in a player that goes away before', async () => {
    const { root, media, unmount } = await mount()
    play(media)
    await choose(root, '15 minutes')
    await expect.poll(() => texts(root).includes('Sleep timer15 min')).toBe(true)
    await unmount()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(16 * MINUTE)
    media.advanceTo(100)
    expect([paused(media), reported.length]).toEqual([0, 1])
  })

  it('waits a minute after an episode that ended, for the next one to find it passed', async () => {
    const { root, media, update } = await mount()
    play(media)
    await choose(root, '15 minutes')
    vi.advanceTimersByTime(15 * MINUTE - 1_000)
    finish(media)
    vi.advanceTimersByTime(30_000)
    expect(reported).toHaveLength(1)

    const next = createFakeRemoteMedia()
    play(next)
    await update({ episode: 1, media: next })
    await expect.poll(() => reported.slice(1)).toEqual([null])
    expect([paused(media), paused(next), next.paused]).toEqual([0, 1, true])
  })

  it('leaves a viewer alone who plays the ended one again in that minute, not what is loaded in its place', async () => {
    const { root, media } = await mount()
    const endBefore = async () => {
      play(media)
      await choose(root, '15 minutes')
      vi.advanceTimersByTime(15 * MINUTE - 1_000)
      finish(media)
      vi.advanceTimersByTime(30_000)
    }
    await endBefore()
    play(media)
    vi.advanceTimersByTime(5_000)
    media.advanceTo(5)
    expect([paused(media), media.paused]).toEqual([0, false])
    expect(reported.slice(1)).toEqual([null])

    await endBefore()
    media.ended = false
    media.dispatchEvent(new Event('emptied'))
    play(media)
    vi.advanceTimersByTime(5_000)
    expect(paused(media)).toBe(1)
    expect(reported.slice(3)).toEqual([null])
  })

  it('is over a minute later when nothing followed', async () => {
    const { root, media } = await mount()
    play(media)
    await choose(root, '15 minutes')
    finish(media)
    vi.advanceTimersByTime(17 * MINUTE)
    expect(reported.slice(1)).toEqual([null])
    play(media)
    vi.advanceTimersByTime(5_000)
    expect(media.paused).toBe(false)
  })
})

describe('a player of a file given a time', () => {
  const source = async () => {
    const bytes = await (await fetch('/test-video.mp4')).arrayBuffer()
    return { ...playerAssets, size: bytes.byteLength, read: async (offset: number, size: number) => bytes.slice(offset, offset + size) }
  }
  const open = async (timer: number) => {
    const { container: root } = await render(<Host {...await source()} autoplay timer={timer} />, box())
    const video = root.querySelector('video')!
    video.muted = true
    const starts: string[] = []
    video.addEventListener('play', () => { starts.push('play') })
    await expect.poll(() => video.readyState, { timeout: 30_000 }).toBeGreaterThan(2)
    return { root, video, starts }
  }

  it('that has passed does not start, until the viewer does', async () => {
    const { root, video, starts } = await open(Date.now() - 1_000)
    expect(reported).toEqual([null])
    // its first frame is there, which is where a player that starts by itself would have
    await expect.poll(() => root.querySelector('.time')?.textContent).toMatch(/^0:00 \/ 0:0[1-9]/)
    expect([starts, video.paused, video.currentTime]).toEqual([[], true, 0])
    root.querySelector<HTMLElement>('button.play')!.click()
    await expect.poll(() => video.currentTime, { timeout: 10_000 }).toBeGreaterThan(0.5)
    expect(starts).toEqual(['play'])
  }, 60_000)

  it('that is still to come starts by itself', async () => {
    const { video } = await open(Date.now() + MINUTE)
    await expect.poll(() => video.currentTime, { timeout: 10_000 }).toBeGreaterThan(0.5)
    expect(reported).toEqual([])
  }, 60_000)
})

describe('the end of this episode', () => {
  /** What the host reads as its episode ends, which is when it would play the next one. */
  const atTheEnd = (media: FakeRemoteMedia) => {
    const seen: number[] = []
    media.addEventListener('ended', () => { seen.push(reported.length) })
    return seen
  }

  it('is the host\'s to act on: the media ends as ever, and is told off only once it plays again', async () => {
    const { root, media } = await mount()
    play(media)
    await choose(root, 'End of this episode')
    expect(reported).toEqual(['episode'])
    const seen = atTheEnd(media)
    finish(media)
    vi.advanceTimersByTime(5 * MINUTE)
    expect([seen, reported, paused(media)]).toEqual([[1], ['episode'], 0])
    play(media)
    expect(reported).toEqual(['episode', null])
    finish(media)
    expect(reported).toHaveLength(2)
  })

  it.each([
    ['another one is loaded in its place', async ({ media }: Awaited<ReturnType<typeof mount>>) => { media.dispatchEvent(new Event('emptied')) }],
    ['another media takes its place', async ({ update }: Awaited<ReturnType<typeof mount>>) => update({ media: createFakeRemoteMedia() })],
    ['its player gives way to the next', async ({ update }: Awaited<ReturnType<typeof mount>>) => update({ media: createFakeRemoteMedia(), episode: 1 })],
  ])('is over once %s, and the next one is not stopped by it', async (_, moveOn) => {
    const player = await mount()
    play(player.media)
    await choose(player.root, 'End of this episode')
    finish(player.media)
    expect(reported).toEqual(['episode'])
    await moveOn(player)
    await expect.poll(() => reported).toEqual(['episode', null])
    openSettings(player.root)
    await expect.poll(() => texts(player.root)).toContain('Sleep timer')
  })

  it('goes on to the one the viewer skips to before it', async () => {
    const { root, media, update } = await mount()
    play(media)
    await choose(root, 'End of this episode')
    const next = createFakeRemoteMedia()
    await update({ media: next, episode: 1 })
    openSettings(root)
    await expect.poll(() => texts(root)).toContain('Sleep timerEnd of this episode')
    expect(reported).toEqual(['episode'])
  })
})

describe('the sleep timer an embedder sets', () => {
  const bridge = async () => {
    const { port1, port2 } = new MessageChannel()
    const mirror = mediaPlayer(port2)
    const media = createFakeRemoteMedia()
    // the framed page offers none itself
    const player = (props: Props) => (
      <MediaPlayer media={media} autoplayNext expose={{ transport: port1 }} {...props as object} />
    )
    const { container: root, rerender } = await render(player({}), box())
    await mirror.ready
    return { mirror, media, root, update: (props: Props) => rerender(player(props)) }
  }

  it('is offered while the embedder is there, and its choices reach it', async () => {
    const { mirror, media, root } = await bridge()
    const offered = () => texts(root).some((text) => text?.startsWith('Sleep timer'))
    try {
      openSettings(root)
      await expect.poll(() => rows(root).length).toBeGreaterThan(0)
      expect([mirror.sleepTimer, offered()]).toEqual([undefined, false])
      mirror.sleepTimer = null
      await expect.poll(offered, { timeout: 5_000 }).toBe(true)
      await expect.poll(() => mirror.sleepTimer).toBeNull()

      play(media)
      await choose(root, '15 minutes')
      const until = Date.now() + 15 * MINUTE
      await expect.poll(() => mirror.sleepTimer).toBe(until)
      vi.advanceTimersByTime(15 * MINUTE)
      expect(paused(media)).toBe(1)
      await expect.poll(() => mirror.sleepTimer).toBeNull()

      mirror.destroy()
      await expect.poll(offered, { timeout: 5_000 }).toBe(false)
    } finally {
      mirror.destroy()
    }
  })

  it('is told along with the first word of what else changed', async () => {
    const { mirror, update } = await bridge()
    try {
      await expect.poll(() => mirror.autoplayNext).toBe(true)
      const heard: unknown[] = []
      mirror.addEventListener('autoplaynextchange', () => heard.push([mirror.autoplayNext, mirror.sleepTimer]))
      await update({ autoplayNext: false, sleepTimer: 'episode' })
      await expect.poll(() => heard, { timeout: 5_000 }).toEqual([[false, 'episode']])
    } finally {
      mirror.destroy()
    }
  })

  it('tells the embedder of the end it reads on ended, and does not stop the next player under the id', async () => {
    const { mirror, media, root, update } = await bridge()
    try {
      const atTheEnd: unknown[] = []
      mirror.addEventListener('ended', () => { atTheEnd.push(mirror.sleepTimer) })
      mirror.sleepTimer = 'episode'
      await expect.poll(() => mirror.sleepTimer, { timeout: 5_000 }).toBe('episode')
      finish(media)
      await expect.poll(() => atTheEnd).toEqual(['episode'])

      const next = createFakeRemoteMedia({ duration: 60 })
      await update({ key: 'next', media: next } as Props)
      await expect.poll(() => mirror.duration).toBe(60)
      await expect.poll(() => mirror.sleepTimer).toBeNull()
      openSettings(root)
      await expect.poll(() => texts(root)).toContain('Sleep timer')
    } finally {
      mirror.destroy()
    }
  })
})
