/// <reference types="node" />
import type { Browser, Page } from 'playwright'
import type { ViteDevServer } from 'vite-plus'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite-plus'
import { afterAll, beforeAll, expect, it } from 'vite-plus/test'

import { findChrome } from './find-chrome'

/**
 * Document Picture-in-Picture, in a real window from a real click.
 *
 * Not a browser test: Vitest runs those in a frame, and `requestWindow` refuses any frame. Nor could a stand in window
 * do: Chromium keeps a media element playing across a move into its own page's picture in picture window only, and
 * resets one moved into any other document, MediaSource closed (Chromium 151, 2026-12-01).
 */

const ROOT = join(import.meta.dirname, '..')
const PAGE = 'tests/fixtures/document-picture-in-picture/index.html'

// The fixture can remove the API, even when the DOM types declare it unconditionally.
declare const window: {
  documentPictureInPicture?: {
    window: (Window & typeof globalThis) | null
    requestWindow: (size?: { width?: number, height?: number }) => Promise<Window>
  }
  asked?: { width?: number, height?: number }
  nextEpisode?: () => void
  emotionSheet?: { insert: (rule: string) => void }
  marked?: HTMLVideoElement
  videoOnMount?: boolean
}

// The bar moves before React binds the window's shortcuts. Wait for the button to reflect the move.
const opened = (page: Page) => page.waitForFunction(
  () => !!window.documentPictureInPicture?.window?.document.querySelector('button.picture-in-picture[aria-pressed="true"]'),
  null,
  { timeout: 10_000 },
)

const closed = (page: Page) => page.waitForFunction(
  () => !window.documentPictureInPicture?.window && !!document.querySelector('.control-bar'),
  null,
  { timeout: 10_000 },
)

/** A move over the picture first: the controls hide while the mouse rests. */
const wake = async (page: Page) => {
  await page.mouse.move(100, 100)
  await page.mouse.move(300, 200)
}

/** A real click, which `requestWindow` needs. Playwright sees the window as a page of its own. */
const openWindow = async (page: Page) => {
  await wake(page)
  const [pip] = await Promise.all([page.context().waitForEvent('page'), page.click('button.picture-in-picture')])
  await opened(page)
  return pip
}

const paused = (page: Page) => page.evaluate(() => window.documentPictureInPicture!.window!.document.querySelector('video')!.paused)

/** How far the player's video gets in a second, wherever it is. */
const playedInASecond = (page: Page) => page.evaluate(async () => {
  const video = (window.documentPictureInPicture?.window?.document ?? document).querySelector('video')!
  const from = video.currentTime
  await new Promise((resolve) => setTimeout(resolve, 1000))
  return { played: video.currentTime - from, sameElement: video === window.marked }
})

let cacheDir: string
let server: ViteDevServer
let browser: Browser

beforeAll(async () => {
  cacheDir = mkdtempSync(join(tmpdir(), 'media-player-document-pip-'))
  server = await createServer({
    root: ROOT,
    configFile: join(ROOT, 'vite.config.ts'),
    cacheDir,
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0, hmr: false },
    optimizeDeps: { entries: [PAGE] },
  })
  await server.listen()
  browser = await chromium.launch({
    executablePath: findChrome(),
    // see the browser project in vite.config.ts
    chromiumSandbox: true,
    headless: !process.env.MEDIA_PLAYER_HEADFUL,
    // `autoplay` asks before the page has had a click
    args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
  })
}, 60_000)

afterAll(async () => {
  await browser?.close()
  await server?.close()
  rmSync(cacheDir, { recursive: true, force: true })
})

/** The first episode playing, in a context of its own, so a window one test opens is not another's. */
const playing = async (withoutDocumentPictureInPicture = false, query = '') => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
  // how a phone's browser, Safari and Firefox look to the player
  if (withoutDocumentPictureInPicture) await context.addInitScript(() => { delete window.documentPictureInPicture })
  const page = await context.newPage()
  const problems: string[] = []
  page.on('pageerror', (error) => problems.push(String(error)))
  page.on('console', (message) => {
    if (message.text().includes('picture in picture')) problems.push(message.text())
  })
  await page.goto(new URL(`${PAGE}${query}`, server.resolvedUrls!.local[0]).href)
  await page.waitForFunction(() => {
    const video = document.querySelector('video')
    return !!video && video.currentTime > 0.3 && !!document.querySelector('button.picture-in-picture')
  }, null, { timeout: 60_000 })
  return { page, problems, close: () => context.close() }
}

it('moves the whole player into a Document Picture-in-Picture window, and back when it closes', async () => {
  const { page, problems, close } = await playing()
  try {
    expect(await page.evaluate(() => window.videoOnMount)).toBe(true)
    await page.evaluate(() => { window.marked = document.querySelector('video')! })
    // jassub sizes its surface once its worker is up, which playback does not wait for
    const inPage = parseFloat(await (await page.waitForFunction(() => {
      const surface = document.querySelector<HTMLCanvasElement>('.subtitles canvas')
      return surface && !('pending' in surface.dataset) && surface.style.width
    }, null, { timeout: 30_000 })).jsonValue() as string)
    expect(inPage).toBeGreaterThan(900)

    const pip = await openWindow(page)
    const moved = await page.evaluate(() => {
      const pip = window.documentPictureInPicture!.window!
      const stage = pip.document.querySelector<HTMLElement>('.media-player-stage')!
      return {
        videosInPage: document.querySelectorAll('video').length,
        elementWindow: !!document.pictureInPictureElement,
        // the host's, from the page's ancestors of the player
        inherited: [
          pip.getComputedStyle(stage).getPropertyValue('--mp-unit').trim(),
          pip.getComputedStyle(stage).getPropertyValue('--mp-font-family').trim(),
          stage.lang,
        ],
        stage: [pip.getComputedStyle(stage).display, pip.getComputedStyle(stage).color],
        bar: pip.getComputedStyle(pip.document.querySelector('.control-bar')!).position,
        boxSizing: pip.getComputedStyle(pip.document.querySelector('.control-bar')!).boxSizing,
        fullscreen: !!pip.document.querySelector('button.full-screen'),
        pressed: pip.document.querySelector('button.picture-in-picture')!.getAttribute('aria-pressed'),
        inPage: Array.from(document.querySelectorAll('button'), (button) => button.textContent),
      }
    })
    // no composite and no mirror: the video itself is in the window, with the chrome and its styles
    expect(moved).toEqual({
      videosInPage: 0,
      elementWindow: false,
      inherited: ['12px', 'Georgia', 'ja'],
      stage: ['flex', 'rgb(255, 255, 255)'],
      bar: 'absolute',
      boxSizing: 'border-box',
      fullscreen: false,
      pressed: 'true',
      inPage: ['Exit picture in picture'],
    })
    const playing = await playedInASecond(page)
    expect(playing.sameElement).toBe(true)
    expect(playing.played).toBeGreaterThan(0.5)

    // React hears a click in the window, and the shortcuts hear its keys
    await wake(pip)
    // tooltips open inside the Document Picture-in-Picture window too
    await pip.hover('button.play')
    await page.waitForFunction(() => {
      const pip = window.documentPictureInPicture?.window
      const tip = pip?.document.querySelector<HTMLElement>('[role="tooltip"][id="play"]')
      return !!tip && tip.textContent?.trim() === 'Pause (k)'
    }, null, { timeout: 2_000 })
    const tipBounds = await page.evaluate(() => {
      const pip = window.documentPictureInPicture!.window!
      const rect = pip.document.querySelector('[role="tooltip"][id="play"]')!.getBoundingClientRect()
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, w: pip.innerWidth, h: pip.innerHeight }
    })
    expect(tipBounds.left).toBeGreaterThanOrEqual(0)
    expect(tipBounds.top).toBeGreaterThanOrEqual(0)
    expect(tipBounds.right).toBeLessThanOrEqual(tipBounds.w)
    expect(tipBounds.bottom).toBeLessThanOrEqual(tipBounds.h)
    await pip.mouse.move(10, 10)
    await page.waitForFunction(() => {
      const pip = window.documentPictureInPicture?.window
      return !pip?.document.querySelector('[role="tooltip"][id="play"]')
    }, null, { timeout: 2_000 })

    await pip.click('.control-bar button.play')
    await expect.poll(() => paused(page)).toBe(true)
    await pip.keyboard.press('k')
    await expect.poll(() => paused(page)).toBe(false)

    // a rule Emotion inserts after the move, through `insertRule` as in production, reaches the window
    await page.evaluate(() => {
      window.emotionSheet!.insert('.mp-late-rule { color: rgb(1, 2, 3); }')
      const pip = window.documentPictureInPicture!.window!
      pip.document.querySelector('.control-bar')!.append(Object.assign(pip.document.createElement('span'), { className: 'mp-late-rule' }))
    })
    await page.waitForFunction(() => {
      const pip = window.documentPictureInPicture!.window!
      return pip.getComputedStyle(pip.document.querySelector('.mp-late-rule')!).color === 'rgb(1, 2, 3)'
    }, null, { timeout: 2_000 })

    // the subtitles are drawn in the window, at the size of the video there
    const subtitles = await page.evaluate(async () => {
      const pip = window.documentPictureInPicture!.window!
      const video = pip.document.querySelector('video')!
      video.pause()
      video.currentTime = 2.5
      for (let attempt = 0; attempt < 50; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        const surface = pip.document.querySelector<HTMLCanvasElement>('.subtitles canvas')
        if (!surface || 'pending' in surface.dataset || !surface.width || video.seeking) continue
        const copy = Object.assign(document.createElement('canvas'), { width: surface.width, height: surface.height })
        const context = copy.getContext('2d')!
        context.drawImage(surface, 0, 0)
        const { data } = context.getImageData(0, 0, copy.width, copy.height)
        let ink = 0
        for (let index = 3; index < data.length; index += 4) if (data[index]! > 16) ink++
        const shown = Math.min(video.clientWidth, video.clientHeight * (video.videoWidth / video.videoHeight))
        if (ink) return { ink, width: parseFloat(surface.style.width), shown }
      }
      return null
    })
    expect(subtitles).not.toBeNull()
    expect(Math.abs(subtitles!.width - subtitles!.shown)).toBeLessThanOrEqual(2)
    // headless opens the window at 1280 by 720 whatever size is asked for, headful at the 560 asked for: neither is
    // the page's 960, so the surface was sized again
    expect(Math.abs(subtitles!.width - inPage)).toBeGreaterThan(100)

    // the control in the window brings it back, still playing
    await page.evaluate(() => window.documentPictureInPicture!.window!.document.querySelector('video')!.play())
    await wake(pip)
    // the window closes under the click, which Playwright may report; `closed` is the check
    await pip.click('button.picture-in-picture').catch(() => {})
    await closed(page)
    const back = await playedInASecond(page)
    expect(back.sameElement).toBe(true)
    expect(back.played).toBeGreaterThan(0.5)
    expect(await page.evaluate(() => ({
      fullscreen: !!document.querySelector('button.full-screen'),
      pressed: document.querySelector('button.picture-in-picture')!.getAttribute('aria-pressed'),
      exit: Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Exit picture in picture'),
    }))).toEqual({ fullscreen: true, pressed: 'false', exit: false })

    // and so does the browser's own close
    await openWindow(page)
    await page.evaluate(() => window.documentPictureInPicture!.window!.close())
    await closed(page)
    const afterClose = await playedInASecond(page)
    expect(afterClose.sameElement).toBe(true)
    expect(afterClose.played).toBeGreaterThan(0.5)

    // the next episode's player takes the window over, with no click
    await openWindow(page)
    await page.evaluate(() => window.nextEpisode!())
    await page.waitForFunction(() => {
      const video = window.documentPictureInPicture?.window?.document.querySelector('video')
      return !!video && video !== window.marked && video.currentTime > 0.3
    }, null, { timeout: 30_000 })
    expect(await page.evaluate(() => document.querySelectorAll('video').length)).toBe(0)
    // the window was taken only after the host's own effect had looked for the video in the page
    expect(await page.evaluate(() => window.videoOnMount)).toBe(true)

    // that player attached while in the window, and still follows its fullscreen once back in the page
    await page.evaluate(() => window.documentPictureInPicture!.window!.close())
    await closed(page)
    await wake(page)
    await page.click('button.full-screen')
    await page.waitForFunction(() => document.querySelector('button.full-screen')?.getAttribute('aria-pressed') === 'true', null, { timeout: 5_000 })
    await page.evaluate(() => document.exitFullscreen())

    expect(problems).toEqual([])
  } finally {
    await close()
  }
}, 120_000)

it('goes on with sound in a window that nobody has pressed, through a turn of the wheel and the next episode', async () => {
  // with the browser's own rule on sound. What Playwright runs in a page counts as a press there, so once the window is open the page itself tells
  const strict = await chromium.launch({ executablePath: findChrome(), chromiumSandbox: true, headless: true, args: ['--mute-audio'] })
  try {
    const page = await strict.newPage({ viewport: { width: 1280, height: 720 } })
    type Told = { refused?: string, pressed: boolean, paused: boolean, time: number, next: boolean, speaker: { x: number, y: number } }
    let told: Told | undefined
    page.on('console', (message) => { if (message.text().startsWith('{"pressed"')) told = JSON.parse(message.text()) })
    await page.goto(new URL(PAGE, server.resolvedUrls!.local[0]).href)
    await page.waitForSelector('button.picture-in-picture', { timeout: 60_000 })
    await page.evaluate(() => {
      const first = document.querySelector('video')!
      let refused: string | undefined
      let quieterAt: number | undefined
      setInterval(() => {
        const view = window.documentPictureInPicture!.window
        const video = view?.document.querySelector<HTMLVideoElement>('.media-player-stage video')
        const speaker = view?.document.querySelector('button.sound')?.getBoundingClientRect()
        if (!view || !video || !speaker) return
        if (!refused) {
          refused = 'not yet'
          const other = Object.assign(view.document.createElement('video'), { src: '/test-video.mp4' })
          view.document.body.append(other)
          other.play().then(() => 'played', (error) => error.name).then((outcome) => {
            other.remove()
            refused = outcome
          })
        }
        if (video.volume < 1 && quieterAt === undefined) {
          quieterAt = video.currentTime
          // as an app may, of its own accord
          for (const muted of [true, false]) video.muted = muted
        }
        // only a film that goes on gets there
        if (video === first && video.currentTime > quieterAt! + 0.5) window.nextEpisode!()
        console.log(JSON.stringify({
          pressed: view.navigator.userActivation.hasBeenActive, refused, paused: video.paused, time: video.currentTime, next: video !== first,
          speaker: { x: speaker.x + speaker.width / 2, y: speaker.y + speaker.height / 2 },
        }))
      }, 100)
    })
    await page.evaluate(() => document.querySelector('video')!.play())
    await page.waitForFunction(() => document.querySelector('video')!.currentTime > 0.3)
    await wake(page)
    const button = (await page.locator('button.picture-in-picture').boundingBox())!
    // `click` would run something in the page once the window is open
    const [pip] = await Promise.all([
      page.context().waitForEvent('page'),
      page.mouse.click(button.x + button.width / 2, button.y + button.height / 2),
    ])
    // the rule is on in this window
    await expect.poll(() => told?.refused, { timeout: 10_000 }).toBe('NotAllowedError')

    const { x, y } = told!.speaker
    await pip.mouse.move(x, y)
    await pip.mouse.wheel(0, 100)
    await expect.poll(() => told!.next && told!.time > 0.5, { timeout: 20_000 }).toBe(true)
    expect(told).toMatchObject({ paused: false, pressed: false })
  } finally {
    await strict.close()
  }
}, 120_000)

it('lists the keys that work in the window, where f does nothing', async () => {
  const { page, problems, close } = await playing()
  try {
    const pip = await openWindow(page)
    await pip.keyboard.press('?')
    const list = () => pip.locator('.shortcut').evaluateAll((rows) => rows.map((row) => row.firstElementChild!.textContent))
    await expect.poll(list).toEqual(['Play or pause', 'Mute', 'Skip', 'Volume', 'One frame', 'Cycle subtitles', 'Fill the screen', 'Save screenshot', 'Stats for nerds'])
    await pip.keyboard.press('f')
    await pip.keyboard.press('k')
    await expect.poll(() => paused(page)).toBe(true)
    expect(await page.evaluate(() => [document, window.documentPictureInPicture!.window!.document].map((owner) => !!owner.fullscreenElement))).toEqual([false, false])
    await pip.keyboard.press('Escape')
    await expect.poll(list).toEqual([])
    expect(problems).toEqual([])
  } finally {
    await close()
  }
}, 120_000)

it('composites the subtitles into an element window where Document Picture-in-Picture is missing', async () => {
  const { page, problems, close } = await playing(true)
  try {
    await wake(page)
    await page.click('button.picture-in-picture')
    await page.waitForFunction(() => !!document.pictureInPictureElement, null, { timeout: 10_000 })
    expect(await page.evaluate(() => {
      const player = document.querySelector('.media-player-stage video')
      return {
        mirror: !!player && document.pictureInPictureElement !== player && document.pictureInPictureElement?.tagName === 'VIDEO',
        playerInPage: !!document.querySelector('.media-player-stage .control-bar'),
        exit: Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Exit picture in picture'),
      }
    })).toEqual({ mirror: true, playerInPage: true, exit: false })
    await page.evaluate(() => document.exitPictureInPicture())
    expect(problems).toEqual([])
  } finally {
    await close()
  }
}, 120_000)

it('offers another sound output in the page, not in its window, where the browser may be unable to ask for it', async () => {
  const { page, problems, close } = await playing()
  try {
    await wake(page)
    await page.click('button.settings')
    await page.waitForSelector('.popover .sound-output')
    await page.keyboard.press('Escape')
    const pip = await openWindow(page)
    await wake(pip)
    await pip.click('button.settings')
    await pip.waitForSelector('.popover.menu')
    expect(await pip.locator('.popover .sound-output').count()).toBe(0)
    expect(problems).toEqual([])
  } finally {
    await close()
  }
}, 120_000)

it('pauses ambient lighting while inside Document Picture-in-Picture and resumes on return', async () => {
  const { page, problems, close } = await playing(false, '?ambient=1')
  try {
    await page.waitForFunction(() => {
      const glow = document.querySelector<HTMLElement>('[data-ambient-glow]')
      const bars = document.querySelector<HTMLElement>('[data-ambient-bars]')
      return glow?.dataset.active === 'true' && bars?.dataset.active === 'true'
    }, null, { timeout: 10_000 })

    const pip = await openWindow(page)
    await page.waitForFunction(() => {
      const pipWin = window.documentPictureInPicture?.window
      return !document.querySelector('[data-ambient-glow]')
        && !pipWin?.document.querySelector('[data-ambient-glow]')
        && !pipWin?.document.querySelector('[data-ambient-bars]')
    }, null, { timeout: 5_000 })

    await pip.close()
    await closed(page)
    await page.waitForFunction(() => {
      const glow = document.querySelector<HTMLElement>('[data-ambient-glow]')
      const bars = document.querySelector<HTMLElement>('[data-ambient-bars]')
      return glow?.dataset.active === 'true' && bars?.dataset.active === 'true'
    }, null, { timeout: 10_000 })
    expect(problems).toEqual([])
  } finally {
    await close()
  }
}, 120_000)

it('takes a turned picture along, asks for a window of its shape and brings it back as it was', async () => {
  const { page, problems, close } = await playing(false, '?file=/picture-wide.mkv')
  /** How far the video is turned and enlarged, and by how much it has to be for all of a 16:9 picture to be seen on its side. */
  const shown = (view: Page) => view.evaluate(() => {
    const video = document.querySelector('video')!
    const { a, b } = new DOMMatrix(getComputedStyle(video).transform)
    const [width, height] = [video.clientWidth, video.clientHeight]
    const whole = Math.min(width / 9, height / 16) / Math.min(width / 16, height / 9)
    return { turn: Math.round(Math.atan2(b, a) * 180 / Math.PI), offBy: Math.abs(Math.hypot(a, b) - whole) < 0.001 ? 0 : Math.hypot(a, b) - whole, height }
  })
  try {
    // a headless browser opens the window at a size of its own
    await page.evaluate(() => {
      const api = window.documentPictureInPicture!
      const { requestWindow } = api
      api.requestWindow = (size) => {
        window.asked = size
        return requestWindow.call(api, size)
      }
    })
    await wake(page)
    await page.click('button.settings')
    await page.click('.popover > div:has-text("Picture")')
    await page.click('.popover > div:has-text("Rotate")')
    await expect.poll(() => shown(page)).toEqual({ turn: 90, offBy: 0, height: 540 })

    const pip = await openWindow(page)
    expect(await page.evaluate(() => window.asked)).toEqual({ width: 560, height: 996 })
    const height = await pip.evaluate(() => innerHeight)
    expect(height).not.toBe(540)
    await expect.poll(() => shown(pip)).toEqual({ turn: 90, offBy: 0, height })

    // red, green, blue and yellow in the file, clockwise from the top left
    const png = (await pip.screenshot()).toString('base64')
    const corners = await page.evaluate(async (png) => {
      const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob())
      const context = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height }).getContext('2d')!
      context.drawImage(bitmap, 0, 0)
      const [x, y, away] = [bitmap.width / 2, bitmap.height / 2, bitmap.height / 8]
      return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([across, down]) =>
        [...context.getImageData(x + across! * away, y + down! * away, 1, 1).data].slice(0, 3).map((value) => Number(value > 128)).join(''))
    }, png)
    expect(corners).toEqual(['110', '100', '010', '001'])

    // and is turned on from the window's own menu
    await wake(pip)
    await pip.click('button.settings')
    await pip.click('.popover > div:has-text("Picture")')
    for (const _ of [1, 2]) await pip.click('.popover > div:has-text("Rotate")')
    await expect.poll(() => shown(pip)).toEqual({ turn: -90, offBy: 0, height })

    await page.evaluate(() => window.documentPictureInPicture!.window!.close())
    await closed(page)
    await expect.poll(() => shown(page)).toEqual({ turn: -90, offBy: 0, height: 540 })
    expect(problems).toEqual([])
  } finally {
    await close()
  }
}, 120_000)
