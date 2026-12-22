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

// MEDIA_PLAYER_GPU=metal, or another backend of ANGLE, runs the same checks on this computer's own graphics card.
const gpu = process.env.MEDIA_PLAYER_GPU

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

/** The app with a 320 by 240 video open. */
const withVideo = async (check: (page: Page) => Promise<void>, { card = true, file = 'test-video.mkv', viewport = { width: 1280, height: 800 } } = {}) => {
  const context = await browser.newContext({ viewport })
  await context.route('https://fkn.app/**', route => route.fulfill({ contentType: 'text/html', body: '' }))
  if (card && !gpu) await context.addInitScript(standIn)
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
const settings = async (page: Page) => {
  await page.mouse.move(300, 300)
  await page.mouse.move(320, 310)
  await page.locator('.control-bar button.settings').click()
}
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

it('redraws a paused picture at twice its size, follows a seek, and gives way to Cadence and back', () => withVideo(async page => {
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

it('rests while the picture is not shown larger than it is, and starts again when it is', () => withVideo(async page => {
  await settings(page)
  await row(page, 'Anime4K').click()
  await expect.poll(() => canvas(page), { timeout: 20_000 }).toMatchObject({ hidden: false })
  await page.setViewportSize({ width: 360, height: 300 })
  await expect.poll(() => canvas(page)).toMatchObject({ hidden: true })
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect.poll(() => canvas(page), { timeout: 20_000 }).toMatchObject({ hidden: false })
}), 90_000)

it('leaves a film of 60 pictures a second alone, which it would make less smooth', async () => {
  const shownAfter = async (page: Page, pictures: number) => {
    await settings(page)
    await row(page, 'Anime4K').click()
    await page.evaluate(pictures => new Promise<void>(resolve => {
      const video = document.querySelector('video')!
      const count = () => pictures-- ? video.requestVideoFrameCallback(count) : resolve()
      video.loop = true
      count()
      void video.play()
    }), pictures)
    return canvas(page)
  }
  await withVideo(async page => expect(await shownAfter(page, 60)).toMatchObject({ hidden: true }), { file: 'frame-step-60.mkv' })
  await withVideo(async page => {
    await shownAfter(page, 10)
    await expect.poll(() => canvas(page), { timeout: 20_000 }).toMatchObject({ hidden: false })
  })
}, 90_000)

it('steps down, then stops, on a card that cannot keep up, and the video plays on', () => withVideo(async page => {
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

it('is not offered without a graphics card, nor for a picture the player decodes itself', async () => {
  const names = (page: Page) => page.locator('.popover').getByRole('switch').evaluateAll(rows => rows.map(row => row.textContent))
  if (!gpu) await withVideo(async page => {
    await settings(page)
    // control: the menu is there, and the browser has answered
    await page.evaluate(() => navigator.gpu.requestAdapter())
    expect(await names(page)).toContain('Normalize volume')
    expect(await names(page)).not.toContain('Anime4K')
  }, { card: false })
  await withVideo(async page => {
    await settings(page)
    await page.evaluate(() => navigator.gpu.requestAdapter())
    expect(await names(page)).toContain('Normalize volume')
    expect(await names(page)).not.toContain('Anime4K')
  }, { file: 'software-mpeg4.mkv' })
}, 90_000)
