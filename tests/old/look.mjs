// look.mjs <engine> <address> <beginning of the pictures' names>: what somebody with this browser sees of the site
import { createRequire } from 'node:module'

const engines = createRequire('/lab/package.json')('playwright')
const [, , engine, address, shots] = process.argv
const films = process.env.FILMS ?? '/work/public'
const browser = await engines[engine].launch(engine === 'firefox' ? { firefoxUserPrefs: { 'media.volume_scale': '0.0', 'media.autoplay.default': 0 } }
  : engine === 'webkit' ? {} : { executablePath: process.env.CHROME || undefined, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] })
const say = (what, value) => console.log('SEEN ' + what.padEnd(16), typeof value === 'string' ? value : JSON.stringify(value))
say('browser', `${engine} ${browser.version()}`)
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage()
const problems = []
page.on('pageerror', error => problems.push('page error: ' + String(error.message ?? error).slice(0, 300)))
page.on('console', message => { if (/error|warning/.test(message.type())) problems.push(message.type() + ': ' + message.text().replace(/\s+/g, ' ').slice(0, 260)) })
const step = async (name, run) => {
  const start = Date.now()
  try { say(name, await run()) } catch (error) { say(name, 'NO: ' + String(error.message ?? error).split('\n')[0].slice(0, 200)) }
  await page.screenshot({ path: `${shots}-${name.replace(/\W+/g, '-')}.png` }).catch(() => {})
  if (problems.length) say('  problems', [...new Set(problems.splice(0))].slice(0, 8))
}
const media = () => page.evaluate(() => {
  const one = document.querySelector('.stage video, .stage audio')
  const said = [...document.querySelectorAll('[role=alert], .notifications > div')].map(note => note.textContent).filter(text => text && !text.startsWith('Opening ')).join(' ')
  return one ? { time: +one.currentTime.toFixed(2), duration: +one.duration.toFixed(1), ready: one.readyState, paused: one.paused, drawn: !!document.querySelector('[data-software-video]'), said } : { said }
})
const until = async (done, wait = 25_000) => {
  const start = Date.now()
  let now
  do { now = await media(); if (done(now)) return `${Date.now() - start} ms ${JSON.stringify(now)}`; await page.waitForTimeout(100) } while (Date.now() - start < wait)
  return `NOT within ${wait / 1000} s: ${JSON.stringify(now)}`
}
const give = async file => {
  await anew()
  await page.evaluate(() => document.querySelector('button[aria-label="Close player"]')?.click())
  await page.waitForFunction(() => !document.querySelector('.stage video, .stage audio'), undefined, { timeout: 8000 }).catch(() => {})
  await page.locator('input[type=file]').first().setInputFiles(`${films}/${file}`)
}
const plays = now => now.time > 0.5 && now.ready > 2 && !now.paused

await step('opens', async () => {
  await page.goto(address, { timeout: 60_000 })
  await page.locator('.player-app').waitFor({ timeout: 30_000 })
  await page.waitForTimeout(1500)
  await page.mouse.click(5, 400)
  return await page.title()
})
await step('lacks', () => page.evaluate(async () => {
  const has = {
    toSorted: () => Array.prototype.toSorted, 'AbortSignal.any': () => AbortSignal.any, 'Promise.withResolvers': () => Promise.withResolvers, 'Set.union': () => Set.prototype.union,
    'iterator helpers': () => globalThis.Iterator?.prototype.map, 'Object.groupBy': () => Object.groupBy, 'regex v': () => new RegExp('a', 'v'), 'URL.canParse': () => URL.canParse,
    ':has': () => CSS.supports('selector(:has(a))'), nesting: () => CSS.supports('selector(& a)'), container: () => CSS.supports('container-type: inline-size'), 'color-mix': () => CSS.supports('color: color-mix(in srgb, red, blue)'),
    dvh: () => CSS.supports('height: 1dvh'), inert: () => 'inert' in HTMLElement.prototype, popover: () => 'popover' in HTMLElement.prototype, 'scrollbar-color': () => CSS.supports('scrollbar-color: red blue'),
    '@starting-style': () => 'CSSStartingStyleRule' in globalThis, 'text-wrap': () => CSS.supports('text-wrap: balance'), 'unprefixed mask': () => CSS.supports('mask-image: none'), 'backdrop-filter': () => CSS.supports('backdrop-filter: blur(1px)'),
    OffscreenCanvas: () => globalThis.OffscreenCanvas, 'WebGL2 offscreen': () => new OffscreenCanvas(1, 1).getContext('webgl2'), VideoDecoder: () => globalThis.VideoDecoder, AudioDecoder: () => globalThis.AudioDecoder,
    OPFS: () => navigator.storage?.getDirectory, createWritable: () => globalThis.FileSystemFileHandle?.prototype.createWritable, 'video frame callback': () => HTMLVideoElement.prototype.requestVideoFrameCallback,
    MediaSource: () => globalThis.MediaSource, 'H.264 in MSE': () => MediaSource.isTypeSupported('video/mp4; codecs="avc1.64001f"'), 'AAC in MSE': () => MediaSource.isTypeSupported('audio/mp4; codecs="mp4a.40.2"'),
    'wasm SIMD': () => WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])),
    'wasm exnref': () => WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 8, 1, 6, 0, 6, 64, 25, 11, 11])), JSPI: () => WebAssembly.Suspending,
  }
  return Object.entries(has).filter(([, test]) => { try { return !test() } catch { return true } }).map(([name]) => name).join(', ')
}))
const anew = async () => {
  if (await page.locator('.player-app').count()) return
  await page.goto(address)
  await page.locator('.player-app').waitFor({ timeout: 20_000 })
  await page.mouse.click(5, 400)
}
await step('mp4', async () => { await give('test-video.mp4'); return until(now => plays(now) || now.said) })
await step('film', async () => { await give('languages.mkv'); return until(now => plays(now) || now.said) })
await step('jump', async () => {
  await page.evaluate(() => { const one = document.querySelector('.stage video'); one.currentTime = one.duration * 0.6 })
  return until(now => now.time > now.duration * 0.6 + 0.3 && now.ready > 2 || now.said)
})
await step('settings menu', async () => {
  await page.mouse.move(500, 300); await page.mouse.move(520, 320)
  await page.locator('.control-bar button.settings').click({ timeout: 8000 })
  await page.locator('.popover.menu').waitFor({ timeout: 8000 })
  return (await page.locator('.popover.menu > div').evaluateAll(all => all.map(row => row.innerText.replace(/\n/g, ' ')))).join(' | ')
})
await step('preview', async () => {
  await page.keyboard.press('Escape')
  await page.mouse.move(640, 300)
  const bar = await page.locator('.stage [role=slider]').first().boundingBox()
  await page.mouse.move(bar.x + bar.width * 0.4, bar.y + bar.height / 2)
  await page.waitForTimeout(2500)
  return page.evaluate(() => { const box = document.querySelector('.thumbnail'); const source = box?.matches('canvas, img') ? box : box?.querySelector('canvas, img'); return source ? `${source.localName} ${source.width}x${source.height}` : 'NO picture' })
})
await step('subtitled film', async () => {
  await give('subtitle-subrip.mkv')
  const said = await until(now => plays(now) || now.said)
  await page.waitForTimeout(3000)
  return said
})
await step('song', async () => {
  await give('song.wma')
  return until(now => plays(now) || now.said)
})
await step('hevc or av1', async () => { await give('software-av1.mkv'); return until(now => plays(now) || now.said) })
await step('mpeg4', async () => { await give('software-mpeg4.mkv'); return until(now => plays(now) || now.said) })
await step('library', async () => {
  await page.evaluate(() => document.querySelector('button[aria-label="Close player"]')?.click())
  await page.waitForTimeout(2500)
  return (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 300)
})
await step('menu', async () => {
  const button = page.getByRole('button', { name: 'Actions for test-video.mp4', exact: true })
  await button.click({ timeout: 8000 })
  await page.locator('.menu:visible').first().waitFor({ timeout: 4000 })
  const seen = await page.locator('.menu:visible').count()
  await page.screenshot({ path: `${shots}-menu-open.png` })
  await page.getByRole('heading', { name: 'Home' }).first().click({ timeout: 4000 })
  await page.waitForTimeout(300)
  return `${seen} open, then ${await page.locator('.menu:visible').count()}`
})
await step('settings', async () => {
  await page.locator('nav').getByRole('button', { name: 'Settings', exact: true }).click({ timeout: 8000 })
  await page.locator('dialog').waitFor({ timeout: 8000 })
  await page.waitForTimeout(800)
  return (await page.locator('dialog').first().innerText()).replace(/\s+/g, ' ').slice(0, 260)
})
await browser.close()
process.exit(0)
