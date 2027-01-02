import assert from 'node:assert/strict'
import { testStream } from './test-stream.mjs'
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
  // A fast browser can load the entire test stream before the cut. Interrupt a specific piece.
  const piece = '0/9.ts'
  const test = await testStream(page, piece)
  const url = new URL(piece, test.url).href
  await Promise.all([page.waitForRequest(url), open(test.url)])
  await page.waitForFunction(() => document.querySelector('.stage video')?.currentTime > 2, null, { timeout: 40_000 })
  const start = await state()
  console.log('stream', JSON.stringify(start))
  assert.equal(start.width, 160)
  assert.deepEqual(start.alerts, [])
  const missed = page.waitForEvent('requestfailed', {
    predicate: request => request.url() === url,
    timeout: 10_000,
  })
  test.cut(true)
  await page.context().setOffline(true)
  await missed
  await page.waitForFunction(time => document.querySelector('.stage video')?.currentTime > time + 0.3, start.time)
  assert.deepEqual((await state()).alerts, [])
  await Promise.all([
    page.locator('.stage [role=alert]').waitFor({ timeout: 10_000 }),
    page.evaluate(() => { document.querySelector('.stage video').currentTime = 300 }),
  ])
  const stopped = await state()
  console.log('offline', JSON.stringify(stopped))
  assert.deepEqual(stopped.alerts, ['No connection. Trying again.'])
  assert.ok(Math.abs(stopped.time - 300) < 0.5)
  assert.ok(test.refused(), 'the network cut was not observed')
  console.log('dropped', test.refused())
  test.cut(false)
  await page.context().setOffline(false)
  await page.waitForFunction(() => document.querySelector('.stage video')?.currentTime > 302, null, { timeout: 60_000 })
  const resumed = await state()
  console.log('back', JSON.stringify(resumed))
  assert.ok(resumed.time < 307)
  assert.deepEqual(resumed.alerts, [])
  console.log('page errors', JSON.stringify(errors))
} finally { await browser.close() }
