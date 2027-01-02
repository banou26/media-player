// Switch from a local film to a stream while the film is opening, with and without volume normalization.
import { createRequire } from 'node:module'
import { silence } from './mute.mjs'
import { testStream } from './test-stream.mjs'
const { chromium, webkit } = createRequire(process.cwd() + '/')('playwright')
const url = process.env.ADDRESS
const browser = await (process.argv[2] === 'webkit' ? webkit : chromium).launch({ headless: true, args: process.argv[2] === 'webkit' ? [] : ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] })
try {
  let played = 0
  for (const normalize of [true, false]) for (const wait of [100, 400, 2000]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    await context.addInitScript(on => { if (!localStorage.getItem('player-settings')) localStorage.setItem('player-settings', JSON.stringify({ device: { normalizeVolume: on } })) }, normalize)
    await silence(context, process.argv[2])
    const page = await context.newPage()
    const test = await testStream(page)
    await page.goto(url)
    await page.locator('.player-app').waitFor()
    await page.mouse.click(5, 400)
    await page.locator('input[type=file]').first().setInputFiles(['public/test-video.mkv'])
    await page.locator('.stage video').waitFor({ state: 'attached' })
    await page.waitForTimeout(wait)
    await page.evaluate(address => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text', address)
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }))
    }, test.url)
    await page.waitForFunction(() => {
      const video = document.querySelector('.stage video')
      return video?.videoWidth === 160 && video.duration > 350 && !video.paused && video.currentTime > 1
    }, null, { timeout: 20_000 })
    console.log('normalize', normalize, 'after', wait, 'ms:', JSON.stringify(await page.evaluate(() => ({
      title: document.title, media: [...document.querySelectorAll('video, audio')].map(one => [one.paused, +one.currentTime.toFixed(1), one.isConnected]), expanded: document.querySelector('.player-app').dataset.expanded,
      text: document.body.innerText.slice(0, 60),
    }))))
    await context.close()
    played++
  }
  console.log('streams played', played)
} finally { await browser.close() }
