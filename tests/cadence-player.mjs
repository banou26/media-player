import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { preview } from 'vite-plus'

// Run after fixtures and build. An optional second clip should contain a smooth pan within its first 45 seconds.
const endpoint = process.env.CADENCE_RIG_CDP
const origin = process.env.PLAYER_ORIGIN
const server = origin ? undefined : await preview({
  configFile: false, build: { outDir: 'build' }, preview: { host: '127.0.0.1', port: 0 },
})
let browser
try {
  browser = endpoint
    ? await chromium.connectOverCDP(endpoint)
    : await chromium.launch({ channel: 'chromium', headless: true, chromiumSandbox: true, args: ['--mute-audio'] })
  const url = new URL(origin || server.resolvedUrls.local[0])
  for (const anime of [false, true]) {
    // The viewer's saved choice would otherwise leak from one check into the next.
    const context = await browser.newContext()
    const page = await context.newPage()
    const errors = []
    const requests = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', request => requests.push(new URL(request.url()).pathname))
    try {
      url.searchParams.set('anime', String(Number(anime)))
      await page.goto(url.href)
      const pan = anime && process.argv[2]
      await page.locator('input[type=file]').first().setInputFiles(resolve(pan || 'public/long-gop.mkv'))
      const video = page.locator('.stage video').first()
      await page.waitForFunction(() => document.querySelector('.stage video')?.readyState >= 2)
      const src = await video.evaluate(v => { v.muted = true; v.pause(); return v.currentSrc })
      assert.ok(src)
      const wake = async () => {
        await page.mouse.move(80, 100)
        await page.mouse.move(145, 130)
      }
      await wake()
      await page.locator('.control-bar button.settings').click()
      await page.locator('.popover.menu').waitFor()
      const toggle = page.getByRole('switch', { name: 'Cadence', exact: true })
      const canvas = page.locator('canvas[data-video-layer]')
      if (anime) {
        assert.ok(await page.evaluate(async () => !!await navigator.gpu?.requestAdapter()), 'A WebGPU adapter is required for the real playback test')
        assert.ok(await toggle.isEnabled())
        assert.equal(await toggle.getAttribute('aria-checked'), 'false')
        await page.locator('.layer-open').click()
        const rate = page.getByRole('combobox', { name: 'Frame rate', exact: true })
        const blur = page.getByRole('combobox', { name: 'Motion blur', exact: true })
        const back = page.locator('.layer-settings .back')
        assert.deepEqual([await rate.inputValue(), await blur.inputValue()], ['60', 'off'])
        await rate.selectOption('48')
        await blur.selectOption('sphinx30')
        assert.equal(await canvas.count(), 0)
        await back.click()
        await toggle.click()
        await page.locator('.layer-open').click()
        assert.deepEqual([await rate.inputValue(), await blur.inputValue()], ['48', 'sphinx30'])
        // Only hosts with licensed FlyHigh assets offer a choice of profiles.
        assert.equal(await page.getByRole('switch', { name: 'Anime', exact: true }).count(), 0)
        await page.locator('.cadence [data-scene]').first().waitFor({ state: 'attached', timeout: 45000 })
        if (pan) {
          await video.evaluate(v => v.play())
          await canvas.waitFor({ state: 'visible', timeout: 45000 })
          assert.deepEqual(await canvas.evaluate(c => [c.width, c.height]), await video.evaluate(v => [v.videoWidth, v.videoHeight]))
          await video.evaluate(v => v.pause())
          await canvas.waitFor({ state: 'hidden' })
        }
        await wake()
        const layer = await canvas.elementHandle()
        const at = await video.evaluate(v => v.currentTime)
        await rate.selectOption('36')
        await blur.selectOption('light')
        assert.deepEqual([await rate.inputValue(), await blur.inputValue()], ['36', 'light'])
        assert.ok(await layer.evaluate(el => el.isConnected))
        assert.deepEqual(await video.evaluate(v => [v.currentTime, v.playbackRate, v.currentSrc]), [at, 1, src])
        await back.click()
        assert.equal(await toggle.getAttribute('aria-checked'), 'true')
        await toggle.click()
        await canvas.waitFor({ state: 'detached' })
      } else {
        assert.equal(await toggle.count(), 0)
        assert.equal(await canvas.count(), 0)
      }
      await video.evaluate(v => { v.currentTime = 1; return v.play() })
      await page.waitForFunction(() => {
        const v = document.querySelector('.stage video')
        return !v.paused && !v.seeking && v.currentTime > 1.2
      })
      assert.equal(await video.evaluate(v => v.currentSrc), src)
      assert.equal(await video.evaluate(v => v.error), null)
      assert.equal(requests.some(path => path.endsWith('.bin')), false)
      assert.deepEqual(errors, [])
      console.log('PASS', pan ? 'visible pan' : anime ? 'Cadence analysis' : 'original video', 'followed by seek and resume')
    } finally { await context.close() }
  }
} finally {
  await browser?.close()
  await server?.close()
}
