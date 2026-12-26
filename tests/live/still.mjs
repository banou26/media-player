// still.mjs <rounds>: opens a film, closes it after a moment, opens the next one, many times with other moments: does each one play?
import { createRequire } from 'node:module'
const { chromium } = createRequire(process.cwd() + '/')('playwright')
const url = process.env.ADDRESS
const rounds = Number(process.argv[2] ?? 30)
const film = name => 'public/' + name
const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] })
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
await context.addInitScript(() => {
  window.contexts = []
  const Native = window.AudioContext
  window.AudioContext = class extends Native {
    constructor(...rest) { super(...rest); this.notes = []; window.contexts.push(this) }
    note(what) { this.notes.push(Math.round(performance.now()) + ' ' + what) }
    close() { this.note('close'); return super.close() }
    suspend() { this.note('suspend'); return super.suspend() }
    resume() { this.note('resume'); return super.resume() }
    createMediaElementSource(element) {
      this.note('route ' + this.state + (element.isConnected ? ' in the page' : ' out of it'))
      this.routed = element
      return super.createMediaElementSource(element)
    }
  }
})
const page = await context.newPage()
page.on('pageerror', error => console.log('page error', error.message))
await page.goto(url)
await page.locator('.player-app').waitFor()
const state = () => page.evaluate(() => {
  const video = document.querySelector('.stage video')
  if (!video) return null
  return {
    paused: video.paused, time: +video.currentTime.toFixed(2), ready: video.readyState,
    sound: window.contexts.filter(({ routed }) => routed === video).map(({ state, notes }) => [state, ...notes].join(', ')),
    all: window.contexts.map(({ state }) => state).join(' '),
  }
})
let bad = 0
for (let round = 0; round < rounds; round++) {
  const wait = [0, 20, 40, 60, 80, 100, 130, 160, 200, 260, 330, 420, 600, 900, 1500][round % 15]
  await page.locator('input[type=file]').first().setInputFiles([film(round % 2 ? 'test-video.mkv' : 'normalizer-aac.mp4')])
  await page.locator('.stage video').waitFor({ state: 'attached' })
  await page.waitForTimeout(wait)
  if (process.argv[3] !== 'direct') await page.evaluate(() => document.querySelector('button[aria-label="Close player"]')?.click())
  await page.locator('input[type=file]').first().setInputFiles([film('frame-step.mkv')])
  const end = Date.now() + 6000
  let last
  while (Date.now() < end) {
    last = await state()
    if (last && !last.paused && last.time > 0.3) break
    await page.waitForTimeout(100)
  }
  if (!(last && last.time > 0.3)) { bad++; console.log('STILL after', wait, 'ms', JSON.stringify(last)) }
  await page.evaluate(() => document.querySelector('button[aria-label="Close player"]')?.click())
  await page.waitForTimeout(300)
}
console.log(url, rounds, 'rounds,', bad, 'stood still')
await browser.close()
