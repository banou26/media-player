import { createRequire } from 'node:module'
import { join } from 'node:path'
const { chromium } = createRequire(join(process.cwd(), 'package.json'))('playwright')
const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] })
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(process.env.ADDRESS)
  await page.locator('.player-app').waitFor()
  const open = url => page.evaluate(url => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text', url)
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }))
  }, url)
  const state = () => page.evaluate(() => {
    const media = document.querySelector('.stage video, .stage audio')
    return { title: document.title, time: media?.currentTime, width: media?.videoWidth, alerts: [...document.querySelectorAll('.stage [role=alert]')].map(one => one.textContent) }
  })
  await open('https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8')
  await page.waitForFunction(() => document.querySelector('.stage video')?.currentTime > 2, null, { timeout: 40_000 })
  console.log('stream', JSON.stringify(await state()))
  await page.context().setOffline(true)
  await page.evaluate(() => { const video = document.querySelector('.stage video'); video.currentTime = 300 })
  await page.locator('.stage [role=alert]').waitFor({ timeout: 60_000 }).catch(() => {})
  console.log('offline', JSON.stringify(await state()))
  await page.context().setOffline(false)
  await page.waitForFunction(() => document.querySelector('.stage video')?.currentTime > 302, null, { timeout: 60_000 })
  console.log('back', JSON.stringify(await state()))
  console.log('page errors', JSON.stringify(errors))
} finally { await browser.close() }
