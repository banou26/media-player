import { mkdirSync } from 'node:fs'
import { webkit } from 'playwright'
mkdirSync('.vitest-attachments/shots', { recursive: true })
const from = Date.now()
const say = (...what) => console.log(((Date.now() - from) / 1000).toFixed(1), ...what)
const soon = (promise, ms = 10_000) => Promise.race([promise.catch(error => 'failed: ' + error.message.split('\n')[0]), new Promise(done => setTimeout(() => done('NO ANSWER'), ms))])
const browser = await webkit.launch()
say('launched', browser.version())
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
page.on('console', message => say('  console', message.type(), message.text().slice(0, 200)))
page.on('pageerror', error => say('  page error', error.message))
page.on('requestfailed', request => say('  request failed', request.url().slice(0, 120), request.failure()?.errorText))
say('goto', !!await soon(page.goto(process.env.ADDRESS), 20_000))
say('app', await soon(page.locator('.player-app').waitFor().then(() => 'there')))
say('film', await soon(page.locator('input[type=file]').first().setInputFiles('public/languages.mkv').then(() => 'given')))
for (let i = 0; i < 6; i++) {
  await new Promise(done => setTimeout(done, 2000))
  say('state', JSON.stringify(await soon(page.evaluate(() => { const v = document.querySelector('.video video'); return { ready: v?.readyState, time: v?.currentTime, width: v?.videoWidth, paused: v?.paused, error: v?.error?.message, words: document.body.innerText.slice(0, 90) } }), 5000)))
}
say('play', await soon(page.evaluate(() => { const v = document.querySelector('.video video'); v.muted = true; return Promise.race([v.play().then(() => 'answered', error => 'refused ' + error), new Promise(r => setTimeout(() => r('no answer'), 4000))]) })))
for (let i = 0; i < 3; i++) {
  await new Promise(done => setTimeout(done, 2000))
  say('state', JSON.stringify(await soon(page.evaluate(() => { const v = document.querySelector('.video video'); return { ready: v?.readyState, time: v?.currentTime, width: v?.videoWidth, paused: v?.paused } }), 5000)))
}
say('shot', !!await soon(page.screenshot({ path: '.vitest-attachments/shots/steps.png' })))
await soon(browser.close(), 5000)
process.exit(0)
