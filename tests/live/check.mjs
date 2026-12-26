import { quiet, silence } from './mute.mjs'
// Opens a film on the site and walks every menu of the player, then the site's own settings, signed out. Run it in a
// media-player checkout that has its fixtures: ADDRESS=<url> node <this file> [chromium|webkit|firefox]
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const { chromium, firefox, webkit } = createRequire(join(process.cwd(), 'package.json'))('playwright')
mkdirSync('.vitest-attachments/shots', { recursive: true })

const [, , name = 'chromium'] = process.argv
const address = process.env.ADDRESS
const browser = await { chromium, firefox, webkit }[name].launch({ headless: true, ...quiet(name) })
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
await silence(context, name)
const page = await context.newPage()
const problems = [], hosts = new Map()
page.on('pageerror', error => problems.push('page error: ' + error.message))
page.on('console', message => { if (message.type() === 'error') problems.push('console: ' + message.text().slice(0, 200)) })
page.on('request', request => { const { host } = new URL(request.url()); if (host) hosts.set(host, (hosts.get(host) ?? 0) + 1) })
const say = (what, value) => console.log(what.padEnd(26), typeof value === 'string' ? value : JSON.stringify(value))
const sleep = ms => new Promise(done => setTimeout(done, ms))

await page.goto(address)
await page.locator('.player-app').waitFor()
await sleep(3000)
say('hosts at rest', [...hosts.keys()])
await page.locator('input[type=file]').first().setInputFiles('public/languages.mkv')
await page.waitForFunction(() => document.querySelector('.video video')?.readyState >= 2, null, { timeout: 60_000 })
await page.evaluate(() => { const video = document.querySelector('.video video'); video.muted = true; return video.play().catch(() => {}) })
await sleep(1500)
say('plays', await page.evaluate(() => { const v = document.querySelector('.video video'); return [v.videoWidth, v.videoHeight, +v.currentTime.toFixed(1), v.error?.message ?? null] }))
const open = async () => {
  await page.mouse.move(500, 300); await page.mouse.move(520, 320)
  if (!await page.locator('.popover').count()) await page.locator('.control-bar button.settings').click()
  await page.locator('.popover.menu').waitFor()
}
await open()
const rows = await page.locator('.popover.menu > div').evaluateAll(all => all.map(row => row.innerText.replace(/\n/g, ' ')))
say('settings rows', rows)
await page.screenshot({ path: `.vitest-attachments/shots/live-${name}-menu.png` })
for (const row of ['Audio', 'Subtitles', 'Chapters', 'Playback speed', 'Sleep timer', 'Picture', 'Sound', 'Sound output', 'Keyboard shortcuts', 'Details']) {
  await open()
  const target = page.locator('.popover.menu > div').filter({ hasText: new RegExp('^' + row + '(?! output)') }).first()
  if (!await target.count()) { say('  ' + row, 'not offered'); continue }
  if (row === 'Sound output') { say('  ' + row, 'offered, not pressed: it would ask for the microphone'); continue }
  await target.click()
  await sleep(500)
  say('  ' + row, (await page.locator('.popover > div').evaluateAll(all => all.map(line => line.innerText.replace(/\n/g, ' ')))).slice(1, 9))
  if (row === 'Details') await page.screenshot({ path: `.vitest-attachments/shots/live-${name}-details.png` })
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape')
}
say('fkn.app before Settings', [...hosts.keys()].filter(host => /(^|\.)fkn\.app$/.test(host) && !address.includes(host)))
await page.keyboard.press('Escape')
await sleep(500)
await page.locator('nav').getByRole('button', { name: 'Settings', exact: true }).click().catch(async () => {
  await page.goto(address); await page.locator('.player-app').waitFor()
  await page.locator('nav').getByRole('button', { name: 'Settings', exact: true }).click()
})
await page.locator('dialog').getByText('FKN account').waitFor()
await sleep(9000)
say('sync row', await page.locator('dialog .setting', { hasText: 'FKN account' }).innerText())
say('fkn.app after Settings', [...hosts.keys()].filter(host => /(^|\.)fkn\.app$/.test(host) && !address.includes(host)))
await page.screenshot({ path: `.vitest-attachments/shots/live-${name}-settings.png` })
say('all hosts', Object.fromEntries(hosts))
say('problems', problems)
await browser.close()
