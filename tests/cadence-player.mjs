import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { preview } from 'vite-plus'

// Run after build, with scripts/fixture.mjs's 24 fps clip and optionally Cadence's 1080p live-pan.mkv.
const endpoint = process.env.CADENCE_RIG_CDP
const origin = process.env.PLAYER_ORIGIN
const server = origin ? undefined : await preview({
  configFile: false, build: { outDir: 'build' }, preview: { host: '127.0.0.1', port: 0 },
})
let browser
try {
  browser = endpoint
    ? await chromium.connectOverCDP(endpoint)
    : await chromium.launch({ channel: 'chromium', headless: true, args: ['--mute-audio'] })
  const context = browser.contexts()[0] ?? await browser.newContext()
  const url = origin || server.resolvedUrls.local[0]
  for (const anime of process.argv[2] ? [false, true] : [false]) {
    const page = await context.newPage()
    const errors = []
    const requests = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('request', r => requests.push(new URL(r.url()).pathname))
    page.on('response', r => { if (r.status() >= 400) console.log('HTTP', r.status(), r.url()) })
    page.on('console', e => {
      if (['error', 'warning'].includes(e.type())) console.log(e.type(), e.text().slice(0, 2100))
    })
    try {
      await page.goto(url + '?anime=' + Number(anime))
      const adapter = await page.evaluate(async () => (await navigator.gpu?.requestAdapter())?.info?.vendor)
      assert.ok(adapter, 'A WebGPU adapter is required for the real playback test')
      const input = page.locator('input[type=file]').first()
      await input.setInputFiles(resolve(anime ? process.argv[2] : 'public/long-gop.mkv'))
      const video = page.locator('video').first()
      await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
      const src = await video.evaluate(async v => { v.muted = true; await v.play(); return v.currentSrc })
      await page.locator('.settings').evaluate(el => el.click())
      const toggle = page.locator('[role=switch][aria-label=Cadence]')
      if (await toggle.getAttribute('aria-checked') !== 'true') await toggle.click()
      await page.locator('.layer-open').click()
      const profile = page.locator('[role=switch][aria-label=Anime]')
      assert.equal(await profile.getAttribute('aria-checked'), String(anime))
      const canvas = page.locator('canvas[data-video-layer]')
      const current = async () => console.log(await page.evaluate(() => {
        const v = document.querySelector('video')
        const layer = document.querySelector('[data-video-layer]')
        const q = v.getVideoPlaybackQuality()
        return { at: v.currentTime, status: document.querySelector('.cadence output')?.textContent,
          width: layer?.width, height: layer?.height, hidden: layer?.hidden,
          dropped: q.droppedVideoFrames, total: q.totalVideoFrames }
      }))
      await canvas.waitFor({ state: 'visible', timeout: anime ? 45000 : 16000 }).catch(async e => { await current(); throw e })
      await current()
      console.log('Enhanced', { anime, adapter, assets: requests.filter(r => /flyhigh|cadence|graph|worker-.*js$/.test(r)) })
      assert.equal(requests.some(r => r.endsWith('.bin')), !anime)
      if (!anime) {
        await video.evaluate(v => { v.pause(); v.currentTime = 6 })
        await canvas.waitFor({ state: 'hidden', timeout: 1000 })
        await video.evaluate(v => v.play())
        await canvas.waitFor({ state: 'visible', timeout: 8000 })
        await current()
      }
      await profile.click()
      assert.equal(await profile.getAttribute('aria-checked'), String(!anime))
      await page.getByRole('button', { name: 'Use automatic' }).click()
      assert.equal(await profile.getAttribute('aria-checked'), String(anime))
      assert.equal(await video.evaluate(v => v.currentSrc), src)
      assert.equal(await video.evaluate(v => v.error), null)
      assert.deepEqual(errors, [])
    } finally { await page.close() }
  }
} finally {
  await browser?.close()
  await server?.close()
}
