import { describe, expect, it, onTestFinished, vi } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { HAND_OVER_MS } from '../../../src/lib/engine/picture-in-picture'
import { playerAssets } from '../../../src/asset-urls'
import { FILE, mistakes, photograph, photoOf, turned } from './picture.fixture'
import { painted } from './subtitle-surface.fixture'

/**
 * Every test that opens a real window lives in this file: the browser has one window, and test files run in
 * parallel, so a window opened in another file takes it from these.
 *
 * An app that plays the next episode in the same document mounts a new player for it (ripple keys its player on the
 * file), so the window has to outlive the player that opened it: a new one would need a click nobody makes.
 */
// 4:3, then 16:9 for the next episode
const FIRST = '/test-video.mkv'
const NEXT = '/frame-step.mkv'

const httpSource = async (file: string) => {
  const head = await fetch(file, { method: 'HEAD' })
  const size = Number(head.headers.get('content-length'))
  if (!head.ok || !size) return null
  return {
    size,
    read: async (offset: number, length: number) => {
      const end = Math.min(offset + length, size) - 1
      if (end < offset) return new ArrayBuffer(0)
      return (await fetch(file, { headers: { range: `bytes=${offset}-${end}` } })).arrayBuffer()
    },
  }
}

// a few pixels of what the window shows
const sample = (video: HTMLVideoElement) => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 32, height: 24 })
  const context = canvas.getContext('2d')!
  context.drawImage(video, 0, 0, 32, 24)
  return context.getImageData(0, 0, 32, 24).data.join()
}

const openWindow = async (firstFile = FIRST, nextFile = NEXT, options = {}) => {
  const [first, next] = await Promise.all([httpSource(firstFile), httpSource(nextFile)])
  if (!first || !next) return null
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  const player = (file: string, source: typeof first) =>
    <MediaPlayer key={file} {...source} {...playerAssets} {...options} autoplay />

  const screen = await render(player(firstFile, first), { container })
  const video = container.querySelector('video')!
  await expect.poll(() => video.readyState, { timeout: 30_000 }).toBeGreaterThanOrEqual(2)
  await expect.poll(() => container.querySelector('button.picture-in-picture'), { timeout: 30_000 }).not.toBeNull()
  const entered = new Promise<PictureInPictureWindow>((resolve) => {
    document.addEventListener('enterpictureinpicture', (event) => {
      resolve((event as PictureInPictureEvent).pictureInPictureWindow)
    }, { once: true, capture: true })
  })
  await userEvent.click(container.querySelector('button.picture-in-picture')!)
  await expect.poll(() => document.pictureInPictureElement, { timeout: 5000 }).not.toBeNull()
  const pipWindow = await entered
  const opened = document.pictureInPictureElement as HTMLVideoElement
  const closed = { at: undefined as number | undefined }
  opened.addEventListener('leavepictureinpicture', () => { closed.at = performance.now() })
  const done = async () => {
    await document.exitPictureInPicture().catch(() => {})
    await screen.unmount()
    container.remove()
  }
  const playNext = () => screen.rerender(player(nextFile, next))
  return { screen, playNext, container, first: video, opened, pipWindow, closed, done }
}

/**
 * A video shown in the page moves its picture only on the page's rendering, which stops with the browser window
 * minimized or off screen, so the window got 4 frames a second there. Hidden, it gives a fresh frame on every paint.
 */
describe('the page while the window is open', () => {
  it('hides its own picture, and shows it again once the window closes', async () => {
    const open = await openWindow()
    if (!open) return
    const { first, done } = open
    try {
      expect(first.style.visibility).toBe('hidden')
      await document.exitPictureInPicture()
      await expect.poll(() => first.style.visibility, { timeout: 3000 }).toBe('')
    } finally {
      await done()
    }
  }, 90_000)
})

describe('a page that is hidden behind the window', () => {
  it('has the window show the subtitle as plain lines, for the one with its styles stands still', async () => {
    const open = await openWindow(FIRST, NEXT, {
      externalSubtitles: [{ id: 'en', language: 'en', label: 'English', format: 'srt', content: '1\n00:00:00,000 --> 00:00:09,000\nHello' }],
      externalSubtitleSelection: { id: 'en', seq: 1 },
    })
    if (!open) return
    const { container, done } = open
    const lines = vi.spyOn(CanvasRenderingContext2D.prototype, 'fillText')
    const hidden = vi.spyOn(document, 'hidden', 'get')
    onTestFinished(() => { lines.mockRestore(); hidden.mockRestore() })
    const show = (seen: boolean) => {
      hidden.mockReturnValue(!seen)
      document.dispatchEvent(new Event('visibilitychange'))
    }
    const styled = () => container.querySelector<HTMLElement>('.subtitles canvas')
    try {
      await expect.poll(styled).toBeTruthy()
      show(false)
      await expect.poll(() => lines.mock.lastCall?.[0]).toBe('Hello')
      show(true)
      await expect.poll(() => container.querySelector('.subtitle-cue-line')).toBeNull()
      expect(styled()!.style.display).toBe('')
    } finally {
      await done()
    }
  }, 90_000)
})

describe('picture in picture across the next episode', () => {
  it('stays open with the next player playing in it, at its shape', async () => {
    const open = await openWindow()
    if (!open) {
      // eslint-disable-next-line no-console
      console.warn('skipped: run `node scripts/fixture.mjs` to generate the test media')
      return
    }
    const { playNext, container, first, opened, pipWindow, closed, done } = open
    try {
      await playNext()
      const swapped = performance.now()
      const next = container.querySelector('video')!
      expect(next, 'a new player').not.toBe(first)
      expect(first.style.visibility, 'the player before shows its picture again').toBe('')
      await expect.poll(() => !next.paused && next.currentTime > 0.5, { timeout: 30_000 }).toBe(true)
      // past the moment a window nobody took over closes
      await new Promise((resolve) => setTimeout(resolve, swapped + HAND_OVER_MS + 500 - performance.now()))
      const shown = sample(opened)
      await expect.poll(() => sample(opened), { timeout: 3000 }).not.toBe(shown)
      expect(document.pictureInPictureElement, 'the same window').toBe(opened)
      expect(next.style.visibility, 'the next player hides its picture').toBe('hidden')
      expect(closed.at, 'never closed').toBeUndefined()
      // a media element taken out of the page is paused by the browser
      expect(opened.isConnected, 'still in the page').toBe(true)
      await expect.poll(() => pipWindow.width / pipWindow.height, { timeout: 3000 })
        .toBeCloseTo(next.videoWidth / next.videoHeight, 1)
    } finally {
      await done()
    }
  }, 90_000)

  it('closes once no player takes it over', async () => {
    const open = await openWindow()
    if (!open) return
    const { screen, opened, closed, done } = open
    try {
      await screen.unmount()
      const unmounted = performance.now()
      expect(document.pictureInPictureElement, 'left for the next player').toBe(opened)
      await expect.poll(() => document.pictureInPictureElement, { timeout: HAND_OVER_MS + 2000 }).toBeNull()
      expect(closed.at! - unmounted).toBeGreaterThanOrEqual(HAND_OVER_MS - 50)
      expect(opened.isConnected).toBe(false)
    } finally {
      await done()
    }
  }, 90_000)
})

describe('a picture turned in the page', () => {
  it('is turned in the window, which takes its shape, and the next episode is straight again', async () => {
    const open = await openWindow('/picture-wide.mkv', '/picture-tall.mkv', { preferredSubtitleLanguage: null })
    if (!open) return
    const { playNext, container, opened, done } = open
    const press = async (label: string) => {
      const find = () => [...container.querySelectorAll<HTMLElement>('.popover > div')].find((row) => row.textContent?.startsWith(label))
      await expect.poll(find).toBeTruthy()
      find()!.click()
    }
    const windowShows = (corners: typeof FILE, shape: number) => expect.poll(() => [
      opened.videoWidth / opened.videoHeight,
      mistakes(photoOf(opened, 10 * opened.videoWidth, 10 * opened.videoHeight), corners, shape),
    ], { timeout: 10_000 }).toEqual([shape, []])
    try {
      await windowShows(FILE, 16 / 9)
      container.querySelector<HTMLElement>('button.settings')!.click()
      await press('Picture')
      await press('Rotate')
      await windowShows(turned(FILE), 9 / 16)
      await press('Rotate')
      await windowShows(turned(turned(FILE)), 16 / 9)
      await playNext()
      await windowShows(FILE, 9 / 16)
      expect(document.pictureInPictureElement).toBe(opened)
    } finally {
      await done()
    }
  }, 90_000)
})

describe('in Safari', () => {
  /** It opens a window only in a press, or in a timer which the press has set for within a second (iPadOS 26.5, 2026-12-23). */
  const likeSafari = () => {
    const { setTimeout } = window
    const { prototype } = HTMLVideoElement
    const { requestPictureInPicture } = prototype
    let [pressed, allowed] = [false, false]
    const allow = () => {
      allowed = true
      setTimeout(() => { pressed = allowed = false })
    }
    const listening = new AbortController()
    const listen = (type: string, listener: (event: Event) => void) => addEventListener(type, listener, { capture: true, signal: listening.signal })
    listen('click', () => {
      pressed = true
      allow()
    })
    for (const type of ['enterpictureinpicture', 'leavepictureinpicture']) {
      listen(type, ({ target }) => { target!.dispatchEvent(new Event('webkitpresentationmodechanged')) })
    }
    Object.defineProperty(prototype, 'webkitPresentationMode', {
      configurable: true,
      get(this: HTMLVideoElement) { return document.pictureInPictureElement === this ? 'picture-in-picture' : 'inline' },
    })
    const mocks = [
      vi.spyOn(Navigator.prototype, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.'),
      vi.spyOn(window, 'setTimeout').mockImplementation(((run: () => void, ms = 0) =>
        setTimeout(pressed && ms <= 1000 ? () => { allow(); run() } : run, ms)) as typeof setTimeout),
      vi.spyOn(prototype, 'requestPictureInPicture').mockImplementation(function (this: HTMLVideoElement) {
        return allowed ? requestPictureInPicture.call(this) : Promise.reject(new DOMException('No press', 'NotAllowedError'))
      }),
    ]
    onTestFinished(() => {
      listening.abort()
      Reflect.deleteProperty(prototype, 'webkitPresentationMode')
      for (const mock of mocks) mock.mockRestore()
    })
  }

  it('takes the film itself, with the lines of its subtitle, which the page does not show as well then', async () => {
    likeSafari()
    const open = await openWindow(FIRST, NEXT, {
      externalSubtitles: [{ id: 'en', language: 'en', label: 'English', format: 'srt', content: '1\n00:00:01,000 --> 00:00:09,000\nHello' }],
      externalSubtitleSelection: { id: 'en', seq: 1 },
    })
    if (!open) return
    const { container, first, opened, done } = open
    container.querySelector('[data-chromium]')!.removeAttribute('data-chromium')
    // Safari moves the box of a track's lines by its margin, and Chromium leaves it over the video
    const moves = [...document.styleSheets].flatMap(({ cssRules }) => [...cssRules]).map(({ cssText }) => cssText)
      .filter((text) => text.includes('text-track-container')).map((text) => text.replace('margin-top:', 'translate: 0'))
    container.append(Object.assign(document.createElement('style'), {
      textContent: [...moves, '.control-bar, .tooltips { opacity: 0 !important }'].join('\n'),
    }))
    const inTheWindow = () => [...first.textTracks].flatMap(({ mode, cues }) => mode === 'showing' ? [...cues!].map((cue) => (cue as VTTCue).text) : [])
    /** White, which neither the film nor what the page shows in its place has in its lower third. */
    const inThePage = async () => {
      const { width, data } = await photograph(container)
      return data.some((_, index) => index % 4 === 0 && index > data.length * 2 / 3 && index / 4 % width > 1 && data[index]! + data[index + 1]! + data[index + 2]! > 700)
    }
    try {
      expect(opened).toBe(first)
      await expect.poll(inTheWindow).toEqual(['Hello'])
      first.currentTime = 2
      expect(await painted(() => container.querySelector('.subtitles canvas'), 10_000), 'its time has come').toBeTruthy()
      expect(await inThePage()).toBe(false)
      await userEvent.click(container.querySelector('button.picture-in-picture')!)
      await expect.poll(() => document.pictureInPictureElement).toBeNull()
      expect(inTheWindow()).toEqual([])
      await expect.poll(inThePage, { timeout: 5000 }).toBe(true)
    } finally {
      await done()
    }
  }, 90_000)

  for (const [file, what] of [['/software-hi10.mkv', 'decodes itself'], ['/picture-turned.mp4', 'turns']] as const) {
    it('takes the picture of a film that the player ' + what, async () => {
      likeSafari()
      const open = await openWindow(file)
      if (!open) return
      const { first, opened, done } = open
      try {
        expect(opened).not.toBe(first)
        const { right, bottom } = opened.getBoundingClientRect()
        expect(Math.min(right, bottom), 'Safari shows nothing of a video outside the view').toBeGreaterThan(0)
        await expect.poll(() => sample(opened).split(',').some((value, index) => index % 4 < 3 && Number(value) > 100)).toBe(true)
      } finally {
        await done()
      }
    }, 90_000)
  }
})
