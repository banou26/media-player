// sweep.mjs <url> <engine> <folder> <out folder> [part/parts]: opens every file of a folder in the app, and writes down what came of it
import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import * as engines from 'playwright'
const [, , url, engine, folder, out, part = '0/1'] = process.argv
mkdirSync(join(out, 'shots'), { recursive: true })
const launch = () => engines[engine].launch(engine === 'firefox'
  ? { headless: true, firefoxUserPrefs: { 'media.volume_scale': '0.0', 'media.autoplay.default': 0 } }
  : engine === 'webkit' ? { headless: true }
  : { headless: true, channel: process.env.CHANNEL || undefined, chromiumSandbox: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] })
const [mine, parts] = part.split('/').map(Number)
const names = readdirSync(folder).sort().filter((_, i) => i % parts === mine)
const song = /\.(wav|m4a|m4b|mp3|aac|ogg|oga|flac|wma|mka|ape|wv|tta|tak|mpc|aiff|aif|caf|amr|awb|au|dsf|mp2|mlp|thd|ra|ac3|eac3|dts|dtshd|opus|w64|voc|shn|oma|aea|qoa)$/i
let browser = await launch(), page, errors = []
const fresh = async () => {
  await page?.context().close().catch(() => {})
  page = await (await browser.newContext({ viewport: { width: 960, height: 600 } })).newPage()
  page.on('pageerror', error => errors.push(error.message.slice(0, 200)))
  await page.goto(url)
  await page.locator('.player-app').waitFor()
  await page.mouse.click(5, 300)
}
const look = () => page.evaluate(() => {
  const media = document.querySelector('.stage video, .stage audio')
  const canvas = [...document.querySelectorAll('.stage canvas')].filter(one => one.width > 1 && getComputedStyle(one).display !== 'none').map(one => `${one.className || 'canvas'} ${one.width}x${one.height}`).join()
  return {
    alert: [...document.querySelectorAll('[role=alert]')].map(one => one.textContent).filter(Boolean).join(' '),
    notes: [...document.querySelectorAll('.notifications > div')].map(one => one.textContent).join(' '),
    canvas, element: media?.localName, time: media?.currentTime, duration: media?.duration, ended: media?.ended, paused: media?.paused, ready: media?.readyState,
    size: media?.videoWidth ? `${media.videoWidth}x${media.videoHeight}` : '',
  }
})
await fresh()
let count = 0
for (const name of names) {
  if (++count % 30 === 0) await fresh()
  errors = []
  const start = Date.now()
  let state = {}
  try {
    const path = join(folder, name)
    if (statSync(path).size > 45e6) { console.log('too big', name); continue }
    await page.locator('input[type=file]').first().setInputFiles([{ name: name.replace(/\W+/g, '-') + (song.test(name) ? '.mka' : '.mkv'), mimeType: '', buffer: readFileSync(path) }])
    while (Date.now() - start < 25_000) {
      state = await look()
      if (state.alert || (state.notes && !state.notes.startsWith('Opening ')) || state.ended || (state.time > 0.3 && !state.paused)) break
      await page.waitForTimeout(100)
    }
    state.kind = state.alert ? 'says' : state.ended ? 'ended' : state.time > 0.3 ? 'plays' : state.notes ? 'notes' : 'nothing'
    state.wait = Date.now() - start
    if (state.kind === 'plays' && !song.test(name)) {
      state.shot = await page.evaluate(() => { const media = document.querySelector('.stage video'); media?.pause(); return media?.currentTime })
      await page.waitForTimeout(400)
      await page.locator('.stage').first().screenshot({ path: join(out, 'shots', name + '.jpg'), type: 'jpeg', quality: 70, timeout: 5000 }).catch(() => {})
      state.shot = await page.evaluate(() => document.querySelector('.stage video')?.currentTime)
    }
    if (state.kind === 'plays' && Number.isFinite(state.duration) && state.duration > 4) {
      const at = state.duration * 0.6, from = Date.now()
      await page.evaluate(at => { const media = document.querySelector('.stage video, .stage audio'); media.currentTime = at; media.play().catch(() => {}) }, at)
      let now
      while (Date.now() - from < 12_000) {
        now = await look()
        if (now.alert || now.ended || now.time > at + 0.3 && now.ready > 2) break
        await page.waitForTimeout(100)
      }
      state.jump = now.alert ? 'says ' + now.alert : now.ended ? 'ended' : now.time > at + 0.3 && now.ready > 2 ? 'plays' : `stands at ${now.time} for ${at}, ready ${now.ready}`
      state.jumpWait = Date.now() - from
    } else if (state.kind === 'nothing' || state.kind === 'says') await page.screenshot({ path: join(out, 'shots', name + '.' + state.kind + '.jpg'), type: 'jpeg', quality: 60, timeout: 5000 }).catch(() => {})
    await page.evaluate(() => document.querySelector('button[aria-label="Close player"]')?.click())
    await page.waitForTimeout(200)
    if (state.alert || await page.locator('.stage video, .stage audio').count()) await fresh()
  } catch (error) {
    Object.assign(state, { kind: 'broke', error: error.message.slice(0, 200) })
    await browser.close().catch(() => {})
    browser = await launch()
    page = undefined
    await fresh()
  }
  appendFileSync(join(out, 'sweep.jsonl'), JSON.stringify({ name, ...state, ...errors.length ? { errors } : {} }) + '\n')
}
await browser.close()
process.exit(0)
