// offline.mjs <url> <engine>: the site is open and has played a film, then the network goes away: do local files still open, and which not?
// FIRST=<film> is what played before (none with FIRST=), FILMS=<list> what is opened without a network. Nothing is routed: that turns the
// browser's cache off.
import { join } from 'node:path'
import { chromium, firefox, webkit } from 'playwright'

const [, , url, engine = 'chromium'] = process.argv
const file = name => join(import.meta.dirname, '../../public', name)
const browser = await { chromium, firefox, webkit }[engine].launch(engine === 'firefox'
  ? { headless: true, firefoxUserPrefs: { 'media.volume_scale': '0.0', 'media.autoplay.default': 0 } }
  : engine === 'webkit' ? { headless: true }
  : { headless: true, chromiumSandbox: true, executablePath: process.env.CHROME || undefined, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] })
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
const page = await context.newPage()
page.on('pageerror', error => console.log('  page error', error.message.slice(0, 200)))
page.on('requestfailed', request => console.log('  failed:', request.url().slice(0, 120), request.failure()?.errorText))
await page.goto(url)
await page.locator('.player-app').waitFor()
const open = async name => {
  await page.locator('input[type=file]').first().setInputFiles([file(name)])
  const start = Date.now()
  let said = ''
  while (Date.now() - start < 15_000) {
    said = await page.evaluate(() => {
      const media = document.querySelector('.stage video, .stage audio')
      const alert = [...document.querySelectorAll('[role=alert]')].map(one => one.textContent).filter(Boolean).join(' ')
      if (alert) return 'says ' + alert
      return media && !media.paused && media.currentTime > 0.3 ? 'plays' : ''
    })
    if (said) break
    await page.waitForTimeout(100)
  }
  console.log(`  ${name}: ${said || 'NOTHING within 15 s'} (${Date.now() - start} ms)`)
  await page.evaluate(() => document.querySelector('button[aria-label="Close player"]')?.click())
  await page.waitForTimeout(800)
}
const first = process.env.FIRST ?? 'test-video.mkv'
console.log(engine, 'with a network')
if (first) for (const name of first.split(',')) await open(name)
else await page.waitForTimeout(4000)
await context.setOffline(true)
console.log(engine, 'without one')
for (const name of (process.env.FILMS ?? 'test-video.mp4,software-hi10.mkv,subtitle-subrip.mkv,anime-chapters.mkv,song.webm,normalizer-opus.webm').split(',')) await open(name)
await browser.close()
