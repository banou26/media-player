import assert from 'node:assert/strict'
import { silence } from './mute.mjs'
import { createRequire } from 'node:module'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const engine = process.argv[2] ?? 'chromium'
const playwright = createRequire(join(process.cwd(), 'package.json'))('playwright')
const options = {
  chromium: { args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] },
  firefox: { firefoxUserPrefs: { 'media.volume_scale': '0.0', 'media.autoplay.default': 0 } },
  webkit: {},
}[engine]
const folder = mkdtempSync(join(tmpdir(), 'live-22-'))
const files = ['Part 10.mp4', 'Part 2.mp4', 'Part 1.mp4'].map(name => {
  copyFileSync('public/normalizer-aac.mp4', join(folder, name))
  return join(folder, name)
})
const browser = await playwright[engine].launch({ headless: true, ...options })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await silence(page, engine)
  await page.goto(process.env.ADDRESS)
  await page.locator('.player-app').waitFor()
  await page.locator('input[type=file]').first().setInputFiles(files)
  await page.locator('.stage video').waitFor({ timeout: 30_000 })
  await page.mouse.move(80, 100)
  await page.mouse.move(145, 130)
  const show = page.getByRole('button', { name: 'Show queue', exact: true })
  if (await show.count()) await show.click()
  await page.locator('.queued strong').nth(2).waitFor()
  const queue = await page.locator('.queued strong').allTextContents()
  console.log(engine, 'queue', JSON.stringify(queue))
  assert.deepEqual(queue, ['Part 1', 'Part 2', 'Part 10'])
  // the site answers any unknown address with its own page
  const second = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  second.on('pageerror', error => errors.push(error.message))
  await second.goto(process.env.ADDRESS)
  await second.locator('.welcome').getByRole('button', { name: 'Open link', exact: true }).click()
  await second.locator('#media-url').fill(process.env.ADDRESS + 'films/no-film-here.mp4')
  const began = Date.now()
  await second.keyboard.press('Enter')
  await second.locator('.notifications').getByText('Could not open the link.').waitFor({ timeout: 20_000 })
  console.log(engine, 'page behind a link refused after', Date.now() - began, 'ms')
  console.log(engine, 'page errors', JSON.stringify(errors))
} finally {
  await browser.close()
  rmSync(folder, { recursive: true, force: true })
}
