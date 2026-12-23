// closing.mjs <url>: opens a film and closes the player after a while, and says what of it is still there 6 seconds later.
// HOW=close,pause,ended,pip (back into the page first),pipwindow (its window closed first),pipaway (closed from the page while in it)
import { join } from 'node:path'
import { chromium, firefox } from 'playwright'

const url = process.argv[2]
const gecko = process.env.ENGINE === 'firefox'
const file = name => join(import.meta.dirname, '../../public', name)
const browser = await (gecko ? firefox : chromium).launch(gecko
  ? { headless: true, firefoxUserPrefs: { 'media.volume_scale': '0.0', 'media.autoplay.default': 0 } }
  : { headless: true, chromiumSandbox: true, executablePath: process.env.CHROME || undefined, channel: process.env.CHROME ? undefined : process.env.CHANNEL, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] })
const films = (process.env.FILMS ?? 'test-video.mkv,test-video.mp4,software-hi10.mkv,normalizer-aac.mp4,song.webm').split(',')
const delays = (process.env.DELAYS ?? '0,40,80,120,180,250,350,500,800,1300,2500,5000').split(',').map(Number)
const how = (process.env.HOW ?? 'close').split(',')
for (const way of how) for (const film of films) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await context.addInitScript(() => {
    window.contexts = []
    const Native = window.AudioContext
    window.AudioContext = class extends Native {
      constructor(...rest) { super(...rest); window.contexts.push(this) }
    }
  })
  await context.route('https://fkn.app/**', route => route.fulfill({ contentType: 'text/html', body: '' }))
  const page = await context.newPage()
  page.on('pageerror', error => console.log('  page error', error.message.slice(0, 200)))
  await page.goto(url)
  await page.locator('.player-app').waitFor()
  await page.locator('input[type=file]').first().setInputFiles([file(film)])
  await page.waitForFunction(() => document.querySelector('.stage video, .stage audio'))
  await page.waitForTimeout(3000)
  const close = async () => {
    await page.keyboard.press('Escape')
    await page.evaluate(() => document.querySelector('button[aria-label="Close player"]')?.click())
    for (let i = 0; i < 20 && await page.locator('.stage video, .stage audio').count(); i++) {
      await page.waitForTimeout(50)
      await page.evaluate(() => document.querySelector('button[aria-label="Close player"]')?.click())
    }
  }
  await close()
  await page.waitForTimeout(3000)
  const count = async () => `${page.workers().length} workers, contexts ${JSON.stringify(await page.evaluate(() => window.contexts.map(one => one.state).filter(one => one !== 'closed')))}, media ${await page.evaluate(() => document.querySelectorAll('video, audio').length)}, in its window ${await page.evaluate(() => window.documentPictureInPicture?.window?.document.querySelectorAll('video, audio').length ?? 0)}`
  console.log(`${way} ${film}: at rest ${await count()}`)
  const rest = page.workers().length
  for (const delay of delays) {
    await page.locator('.browser').getByRole('button', { name: new RegExp('^Play ' + film.replace('.', '\\.')) }).first().click()
    await page.locator('.stage').waitFor()
    await page.waitForTimeout(delay)
    if (way.startsWith('pip')) {
      await page.mouse.move(400, 300)
      await page.evaluate(() => document.querySelector('.stage button[aria-label="Picture in picture"]')?.click())
      await page.waitForTimeout(700)
      if (way === 'pip') await page.evaluate(() => [...document.querySelectorAll('.stage button')].find(one => one.textContent === 'Exit picture in picture')?.click())
      if (way === 'pipwindow') await page.evaluate(() => window.documentPictureInPicture?.window?.close())
      if (way === 'pipaway') await page.evaluate(() => document.querySelector('button[aria-label="Close player"]')?.click())
      if (way !== 'pipaway') await page.waitForTimeout(300)
    }
    if (way === 'pause') await page.evaluate(() => document.querySelector('.stage video, .stage audio')?.pause())
    if (way === 'ended') await page.evaluate(() => { const media = document.querySelector('.stage video, .stage audio'); if (media?.duration) media.currentTime = media.duration - 0.1 })
    if (way === 'ended') await page.waitForTimeout(1500)
    await close()
    await page.waitForTimeout(1500)
    const soon = await count()
    await page.waitForTimeout(6000)
    const later = await count()
    const bad = page.workers().length > rest || !later.includes('contexts [], media 0, in its window 0')
    console.log(`  after ${delay} ms: ${soon} | later ${later}${bad ? '   <<<' : ''}${bad ? ' ' + page.workers().map(one => one.url().split('/').pop().slice(0, 40)) : ''}`)
  }
  await context.close()
}
await browser.close()
