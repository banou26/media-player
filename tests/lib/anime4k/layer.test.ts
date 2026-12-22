/// <reference types="node" />
import type { Browser, Page } from 'playwright'
import type { ViteDevServer } from 'vite-plus'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite-plus'
import { afterAll, beforeAll, expect, it } from 'vite-plus/test'

import { findChrome } from '../../find-chrome'

const root = join(import.meta.dirname, '../../..')
const cacheDir = mkdtempSync(join(tmpdir(), 'anime4k-layer-'))
let server: ViteDevServer
let browser: Browser

// MEDIA_PLAYER_GPU=metal, or another backend of ANGLE, runs these on this computer's own graphics card. Without it the
// processor plays one, which takes a minute here and is too slow for GitHub's runner.
const gpu = process.env.MEDIA_PLAYER_GPU
const onCard = it.skipIf(!gpu && !!process.env.CI)

beforeAll(async () => {
  server = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir, server: { host: '127.0.0.1', port: 0, hmr: false }, logLevel: 'silent' })
  await server.listen()
  browser = await chromium.launch({
    executablePath: findChrome(), headless: true, chromiumSandbox: true,
    args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--enable-unsafe-webgpu',
      ...gpu ? ['--use-angle=' + gpu] : ['--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader']],
  })
}, 60_000)

afterAll(async () => {
  await browser?.close()
  await server?.close()
  rmSync(cacheDir, { recursive: true, force: true })
})

/** Chromium's software card draws, but takes no video frames. Hand it their pixels, and let it pass for a real one. */
const standIn = () => {
  Object.defineProperty(GPUAdapterInfo.prototype, 'isFallbackAdapter', { get: () => false })
  GPUQueue.prototype.copyExternalImageToTexture = function ({ source }, destination, size) {
    const [width, height] = size as [number, number]
    const context = new OffscreenCanvas(width, height).getContext('2d')!
    context.drawImage(source as HTMLVideoElement, 0, 0)
    const { data } = context.getImageData(0, 0, width, height)
    const half = (value: number) => {
      if (!value) return 0
      const exponent = Math.floor(Math.log2(value))
      return (exponent + 15) << 10 | Math.round((value / 2 ** exponent - 1) * 1024)
    }
    const steps = Uint16Array.from({ length: 256 }, (_, value) => half(value / 255))
    this.writeTexture(destination, Uint16Array.from(data, value => steps[value]!), { bytesPerRow: width * 8 }, [width, height])
  }
}

/** The app with a 320 by 240 video open. `prepare` runs in the page before anything of the app's. */
const withVideo = async (check: (page: Page) => Promise<void>, { card = true, file = 'test-video.mkv', prepare = () => {} } = {}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await context.route('https://fkn.app/**', route => route.fulfill({ contentType: 'text/html', body: '' }))
  if (card && !gpu) await context.addInitScript(standIn)
  await context.addInitScript(prepare)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(server.resolvedUrls!.local[0])
    await page.locator('.player-app').waitFor()
    await page.locator('input[type=file]').setInputFiles(join(root, 'public', file))
    await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 0)
    await page.evaluate(() => document.querySelector('video')!.pause())
    await check(page)
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
}
// again when the controls have hidden themselves before the click, as they do on a computer with much else to do
const settings = (page: Page) => expect.poll(async () => {
  await page.mouse.move(300, 300)
  await page.mouse.move(320, 310)
  await page.locator('.control-bar button.settings').click({ timeout: 1_000 }).catch(() => {})
  return page.locator('.popover').isVisible()
}, { timeout: 20_000 }).toBe(true)
const row = (page: Page, name: string) => page.locator('.popover').getByRole('switch', { name })
const canvas = (page: Page) => page.evaluate(() => {
  const layer = document.querySelector<HTMLCanvasElement>('canvas[data-video-layer]')
  return layer && { hidden: layer.hidden, width: layer.width, height: layer.height }
})
/** How much two pictures of the screen differ on average, in steps of 255. */
const difference = (page: Page, one: Buffer, other: Buffer) => page.evaluate(async shots => {
  const [left, right] = await Promise.all(shots.map(async shot => {
    const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + shot)).blob())
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    return context.getImageData(0, 0, bitmap.width, bitmap.height).data
  }))
  return left!.reduce((sum, value, i) => sum + Math.abs(value - right![i]!), 0) / left!.length
}, [one.toString('base64'), other.toString('base64')])
// where the test picture has both edges and something that moves, clear of the menu and the controls
const look = (page: Page) => page.screenshot({ clip: { x: 150, y: 400, width: 600, height: 290 } })

onCard('redraws a paused picture at twice its size, follows a seek, and gives way to Cadence and back', () => withVideo(async page => {
  const seek = async (time: number) => {
    await page.evaluate(time => { document.querySelector('video')!.currentTime = time }, time)
    await page.waitForFunction(() => !document.querySelector('video')!.seeking)
  }
  expect(await canvas(page)).toBeNull()
  await settings(page)
  await seek(1)
  await row(page, 'Anime4K').click()
  await expect.poll(() => canvas(page), { timeout: 20_000 }).toEqual({ hidden: false, width: 640, height: 480 })
  // Beside the video itself at the same moment: after a seek to between two pictures, Chrome shows either.
  const offUnder = async () => {
    const drawn = await look(page)
    const show = (opacity: string) => page.evaluate(opacity => {
      document.querySelector<HTMLElement>('canvas[data-video-layer]')!.style.opacity = opacity
    }, opacity)
    await show('0')
    const off = await difference(page, drawn, await look(page))
    await show('')
    return off
  }
  const follows = () => expect.poll(async () => {
    const off = await offUnder()
    return off > 0.05 && off < 5
  }, { timeout: 10_000 }).toBe(true)
  await follows()
  const first = await look(page)
  await seek(3)
  await follows()
  expect(await difference(page, first, await look(page))).toBeGreaterThan(10)
  if (process.env.MEDIA_PLAYER_SHOTS) {
    await page.screenshot({ path: '.vitest-attachments/shots/anime4k-on.png' })
    await page.evaluate(() => { document.querySelector<HTMLElement>('canvas[data-video-layer]')!.style.opacity = '0' })
    await page.screenshot({ path: '.vitest-attachments/shots/anime4k-off.png' })
  }

  await row(page, 'Cadence').click()
  expect(await row(page, 'Anime4K').getAttribute('aria-checked')).toBe('false')
  const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem('player-settings')!).device.videoLayer)
  expect(await kept()).toBe('media-player.cadence')
  await row(page, 'Anime4K').click()
  expect([await row(page, 'Cadence').getAttribute('aria-checked'), await kept()]).toEqual(['false', 'media-player.anime4k'])
  await expect.poll(() => canvas(page), { timeout: 20_000 }).toEqual({ hidden: false, width: 640, height: 480 })
  await row(page, 'Anime4K').click()
  await expect.poll(() => canvas(page)).toBeNull()
  expect(await kept()).toBeNull()
}), 90_000)

onCard('lets go of the card while the picture is not shown larger than it is or the tab is hidden, and starts again after', () => withVideo(async page => {
  const state = async () => [(await canvas(page))?.hidden, await page.evaluate(() => document.documentElement.dataset.cards)]
  const turn = (hidden: boolean) => page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  await settings(page)
  await row(page, 'Anime4K').click()
  await expect.poll(state, { timeout: 20_000 }).toEqual([false, '1'])
  await page.setViewportSize({ width: 360, height: 300 })
  await expect.poll(state).toEqual([true, '0'])
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect.poll(state, { timeout: 20_000 }).toEqual([false, '1'])
  await turn(true)
  await expect.poll(state).toEqual([true, '0'])
  await turn(false)
  await expect.poll(state, { timeout: 20_000 }).toEqual([false, '1'])
}, { prepare: () => {
  const { requestDevice } = GPUAdapter.prototype, { destroy } = GPUDevice.prototype
  const count = (by: number) => {
    const { dataset } = document.documentElement
    dataset.cards = String(Number(dataset.cards ?? 0) + by)
  }
  GPUAdapter.prototype.requestDevice = async function (...args) {
    const device = await requestDevice.apply(this, args)
    count(1)
    return device
  }
  GPUDevice.prototype.destroy = function () {
    count(-1)
    return destroy.call(this)
  }
} }), 90_000)

onCard('goes on from a paused picture without a blink, and draws one paused before the speed of the film is known', () => withVideo(async page => {
  await settings(page)
  await row(page, 'Anime4K').click()
  await expect.poll(() => canvas(page), { timeout: 20_000 }).toMatchObject({ hidden: false })
  const blinks = await page.evaluate(() => new Promise<number>(resolve => {
    const video = document.querySelector('video')!
    let blinks = 0, pictures = 12
    new MutationObserver(() => blinks++).observe(document.querySelector('canvas[data-video-layer]')!, { attributeFilter: ['hidden'] })
    const count = () => pictures-- ? video.requestVideoFrameCallback(count) : resolve(blinks)
    count()
    video.loop = true
    void video.play()
  }))
  expect(blinks).toBe(0)

  await row(page, 'Anime4K').click()
  await expect.poll(() => canvas(page)).toBeNull()
  // a film as slow as a slide show, whose next picture is a long time coming
  await page.evaluate(() => { HTMLVideoElement.prototype.requestVideoFrameCallback = () => 0 })
  await row(page, 'Anime4K').click()
  const at = () => page.evaluate(() => document.querySelector('video')!.currentTime)
  const from = await at()
  await expect.poll(async () => Math.abs(await at() - from)).toBeGreaterThan(0.5)
  expect(await canvas(page)).toMatchObject({ hidden: true })
  await page.evaluate(() => document.querySelector('video')!.pause())
  await expect.poll(() => canvas(page), { timeout: 20_000 }).toMatchObject({ hidden: false })
}), 90_000)

onCard('waits for a film that has no picture to give yet, and lets go of one that is taken away', () => withVideo(async page => {
  await settings(page)
  await row(page, 'Anime4K').waitFor()
  await page.evaluate(() => {
    const { copyExternalImageToTexture } = GPUQueue.prototype
    GPUQueue.prototype.copyExternalImageToTexture = () => {
      GPUQueue.prototype.copyExternalImageToTexture = copyExternalImageToTexture
      document.body.dataset.refused = ''
      throw new DOMException('Failed to import texture from video element that does not have back resource.', 'OperationError')
    }
  })
  await row(page, 'Anime4K').click()
  await page.locator('body[data-refused]').waitFor({ timeout: 20_000 })
  expect(await canvas(page)).toMatchObject({ hidden: true })
  await page.evaluate(() => { document.querySelector('video')!.currentTime = 2 })
  await expect.poll(() => canvas(page), { timeout: 20_000 }).toMatchObject({ hidden: false })

  // the film goes while its last picture is still on the card
  await page.evaluate(() => {
    const { onSubmittedWorkDone } = GPUQueue.prototype
    GPUQueue.prototype.onSubmittedWorkDone = async function () {
      await onSubmittedWorkDone.call(this)
      document.body.dataset.drawn = ''
      await new Promise(resolve => document.addEventListener('finish', resolve))
    }
  })
  await page.setViewportSize({ width: 1270, height: 800 })
  await page.locator('body[data-drawn]').waitFor()
  await page.evaluate(() => {
    const video = document.querySelector('video')!
    return new Promise(resolve => {
      video.addEventListener('emptied', resolve)
      video.removeAttribute('src')
      video.load()
    })
  })
  expect(await page.evaluate(async () => {
    document.dispatchEvent(new Event('finish'))
    await new Promise(resolve => setTimeout(resolve))
    return document.querySelector<HTMLCanvasElement>('canvas[data-video-layer]')!.hidden
  })).toBe(true)
}), 90_000)

onCard('puts nothing on the card for a switch that is off again by then', () => withVideo(async page => {
  const made = () => page.evaluate(() => ({ ...document.body.dataset }))
  await settings(page)
  await row(page, 'Anime4K').waitFor()
  await page.evaluate(() => {
    const { requestDevice } = GPUAdapter.prototype, { createTexture, destroy } = GPUDevice.prototype
    GPUAdapter.prototype.requestDevice = async function (...args) {
      const device = await requestDevice.apply(this, args)
      document.body.dataset.device = 'waiting'
      await new Promise(resolve => document.addEventListener('finish', resolve))
      return device
    }
    GPUDevice.prototype.createTexture = function (...args) {
      document.body.dataset.textures = ''
      return createTexture.apply(this, args)
    }
    GPUDevice.prototype.destroy = function () {
      document.body.dataset.device = 'gone'
      return destroy.call(this)
    }
  })
  await row(page, 'Anime4K').click()
  await expect.poll(made, { timeout: 20_000 }).toEqual({ device: 'waiting' })
  await row(page, 'Anime4K').click()
  await page.evaluate(() => document.dispatchEvent(new Event('finish')))
  await expect.poll(made).toEqual({ device: 'gone' })
}), 90_000)

onCard('leaves a film of 60 pictures a second alone, which it would make less smooth, on a busy computer too', async () => {
  // Such a film whatever this computer makes of it, of which every third picture never reaches the screen. The browser
  // says so in the time of the next one, not in its count.
  const busy = () => {
    const { requestVideoFrameCallback } = HTMLVideoElement.prototype
    const told = new WeakMap<VideoFrameRequestCallback, number>()
    HTMLVideoElement.prototype.requestVideoFrameCallback = function (callback) {
      return requestVideoFrameCallback.call(this, (now, metadata) => {
        const count = (told.get(callback) ?? 0) + 1
        told.set(callback, count)
        callback(now, { ...metadata, presentedFrames: count, mediaTime: Math.floor(count * 1.5) / 60 })
      })
    }
  }
  /** How often a card was opened over some pictures of playback. */
  const opened = async (page: Page) => {
    await settings(page)
    await row(page, 'Anime4K').waitFor()
    return page.evaluate(() => new Promise<number>(resolve => {
      const { requestDevice } = GPUAdapter.prototype
      let opened = 0, pictures = 30
      GPUAdapter.prototype.requestDevice = function (...args) {
        opened++
        return requestDevice.apply(this, args)
      }
      const video = document.querySelector('video')!
      const count = () => pictures-- ? video.requestVideoFrameCallback(count) : resolve(opened)
      video.loop = true
      void video.play().then(() => {
        [...document.querySelectorAll<HTMLElement>('.popover [role=switch]')].find(row => row.textContent === 'Anime4K')!.click()
        count()
      })
    }))
  }
  await withVideo(async page => {
    expect(await opened(page)).toBe(0)
    expect(await canvas(page)).toMatchObject({ hidden: true })
  }, { prepare: busy })
  await withVideo(async page => {
    expect(await opened(page)).toBe(1)
    await expect.poll(() => canvas(page), { timeout: 20_000 }).toMatchObject({ hidden: false })
  })
}, 120_000)

onCard('steps down, then stops, on a card that cannot keep up, and the video plays on', () => withVideo(async page => {
  const warnings: string[] = []
  page.on('console', message => { if (message.type() === 'warning') warnings.push(message.text()) })
  await settings(page)
  await row(page, 'Anime4K').click()
  await expect.poll(() => canvas(page), { timeout: 20_000 }).toMatchObject({ hidden: false })
  await page.evaluate(() => {
    const video = document.querySelector('video')!
    video.loop = true
    // every picture takes as long as three of the video's
    const { onSubmittedWorkDone } = GPUQueue.prototype
    GPUQueue.prototype.onSubmittedWorkDone = async function () {
      await onSubmittedWorkDone.call(this)
      await new Promise(resolve => setTimeout(resolve, 120))
    }
    void video.play()
  })
  await expect.poll(() => canvas(page), { timeout: 60_000 }).toMatchObject({ hidden: true })
  await expect.poll(() => warnings.some(text => /Anime4K stopped.*too slow/.test(text)), { timeout: 40_000 }).toBe(true)
  const at = () => page.evaluate(() => document.querySelector('video')!.currentTime)
  const before = await at()
  await expect.poll(at).not.toBe(before)
}), 120_000)

it('is not offered where it cannot work', async () => {
  // switched on by the viewer before, so that it would run at once if it could
  const chosen = () => {
    localStorage.setItem('player-settings', JSON.stringify({ device: { videoLayer: 'media-player.anime4k' } }))
    new MutationObserver(() => {
      if (document.querySelector('canvas[data-video-layer]')) document.documentElement.dataset.layer = ''
    }).observe(document, { subtree: true, childList: true })
  }
  const refused = async (page: Page) => {
    await settings(page)
    // control: the menu is there, and the browser has answered
    await page.evaluate(async () => (await navigator.gpu.requestAdapter())!.requestDevice())
    const names = (await page.locator('.popover').getByRole('switch').allTextContents()).join()
    expect(names).toContain('Normalize volume')
    expect(names).not.toContain('Anime4K')
    // not for a moment
    expect(await page.locator('[data-layer]').count()).toBe(0)
  }
  // without a graphics card
  if (!gpu) await withVideo(refused, { card: false, prepare: chosen })
  // in a browser that hands the card no video, as Firefox 161
  await withVideo(refused, { prepare: () => {
    localStorage.setItem('player-settings', JSON.stringify({ device: { videoLayer: 'media-player.anime4k' } }))
    GPUQueue.prototype.copyExternalImageToTexture = () => { throw new TypeError('HTMLVideoElement could not be converted') }
  } })
  // a picture the player decodes itself
  await withVideo(refused, { file: 'software-mpeg4.mkv', prepare: chosen })
  // HDR, whose values only the browser knows how to show
  await withVideo(async page => {
    expect(await page.locator('canvas[data-software-video]').count()).toBe(0)
    await refused(page)
  }, { file: 'hdr-pq.mkv', prepare: chosen })
}, 120_000)
