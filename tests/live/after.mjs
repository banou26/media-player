// after.mjs [webkit]: a film, then a stream by link, and the other way round, with Normalize volume on and off: is there an element on the page?
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
const { chromium, webkit } = createRequire(process.cwd() + '/')('playwright')
const url = process.env.ADDRESS
const types = { mp4: 'video/mp4', m3u8: 'application/vnd.apple.mpegurl', ts: 'video/mp2t', wav: 'audio/wav' }
const server = createServer(async (request, answer) => {
  answer.setHeader('access-control-allow-origin', '*')
  answer.setHeader('access-control-allow-headers', '*')
  answer.setHeader('access-control-allow-private-network', 'true')
  try {
    const name = decodeURIComponent(new URL(request.url, 'http://x').pathname)
    answer.setHeader('content-type', types[name.split('.').pop()] ?? 'application/octet-stream')
    answer.end(await readFile('public' + name))
  } catch { answer.statusCode = 404; answer.end() }
}).listen(0)
await new Promise(done => server.on('listening', done))
const host = `http://localhost:${server.address().port}`
const browser = await (process.argv[2] === 'webkit' ? webkit : chromium).launch({ headless: true, args: process.argv[2] === 'webkit' ? [] : ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] })
for (const normalize of [true, false]) for (const wait of [100, 400, 2000]) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await context.addInitScript(on => { if (!localStorage.getItem('player-settings')) localStorage.setItem('player-settings', JSON.stringify({ device: { normalizeVolume: on } })) }, normalize)
  const page = await context.newPage()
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
  }, process.env.STREAM ?? host + '/stream/index.m3u8')
  await page.waitForTimeout(4000)
  console.log('normalize', normalize, 'after', wait, 'ms:', JSON.stringify(await page.evaluate(() => ({
    title: document.title, media: [...document.querySelectorAll('video, audio')].map(one => [one.paused, +one.currentTime.toFixed(1), one.isConnected]), expanded: document.querySelector('.player-app').dataset.expanded,
    text: document.body.innerText.slice(0, 60),
  }))))
  await context.close()
}
await browser.close(); server.close()
