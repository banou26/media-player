import assert from 'node:assert/strict'
import { silence } from './mute.mjs'
import { createRequire } from 'node:module'
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const [, , engine = 'chromium', films = 'public'] = process.argv
const playwright = createRequire(join(process.cwd(), 'package.json'))('playwright')
const options = {
  chromium: { args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] },
  firefox: { firefoxUserPrefs: { 'media.volume_scale': '0.0', 'media.autoplay.default': 0 } },
  webkit: {},
}[engine]
const folder = mkdtempSync(join(tmpdir(), 'live-23-'))
const put = (from, name) => { copyFileSync(join(films, from), join(folder, name)); return join(folder, name) }
const browser = await playwright[engine].launch({ headless: true, ...options })
const errors = []
const open = async files => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.on('pageerror', error => errors.push(error.message))
  await silence(page, engine)
  await page.goto(process.env.ADDRESS)
  await page.locator('.player-app').waitFor()
  await page.locator('input[type=file]').first().setInputFiles(files)
  await page.waitForFunction(() => { const v = document.querySelector('.stage video'); return v && v.currentTime > 0.2 }, undefined, { timeout: 30_000 })
  return page
}
try {
  // letters that the renderer's fonts lack, in a file named with a written out language
  const lines = join(folder, 'Film.Chinese.srt')
  writeFileSync(lines, '1\n00:00:00,000 --> 00:01:00,000\n你好 😀 H₂O ₹5\n')
  let page = await open([put('normalizer-aac.mp4', 'Film.mp4'), lines])
  if (!await page.locator('.subtitle-cue-line').count()) {
    await page.mouse.move(80, 100)
    await page.mouse.move(145, 130)
    await page.locator('.control-bar button.subtitles').click()
    await page.locator('.track-list > div').filter({ hasText: /Chinese|Film/ }).first().click()
  }
  await page.locator('.subtitle-cue-line').waitFor({ timeout: 10_000 }).catch(async () => {
    console.log(engine, 'rows', JSON.stringify(await page.locator('.track-list > div').allTextContents()), JSON.stringify(await page.locator('[role=alert], .notifications').allTextContents()))
    await page.screenshot({ path: `.vitest-attachments/preview-${engine}-none.png` })
  })
  const cues = await page.locator('.subtitle-cue-line').allTextContents()
  console.log(engine, 'line', JSON.stringify(cues))
  assert.deepEqual(cues, ['你好 😀 H₂O ₹5'])
  // the preview over the seek bar has the film's own shape
  const bar = await page.locator('.progress-bar .padding').boundingBox()
  await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2)
  await page.mouse.move(bar.x + bar.width / 2 + 5, bar.y + bar.height / 2)
  const preview = await page.waitForFunction(() => {
    const image = [...document.querySelectorAll('.progress-bar img, .thumbnail img, [class*=thumbnail] img')].find(one => one.naturalWidth)
    const video = document.querySelector('.stage video')
    return image && { preview: +(image.naturalWidth / image.naturalHeight).toFixed(2), film: +(video.videoWidth / video.videoHeight).toFixed(2) }
  }, undefined, { timeout: 15_000 }).then(handle => handle.jsonValue(), () => 'none')
  console.log(engine, 'shape', JSON.stringify(preview))
  assert.ok(Math.abs(preview.preview - preview.film) < 0.02, 'preview shape differs from the film or is missing')
  await page.close()

  page = await open([put('picture-turned.mp4', 'Upright.mp4')])
  const upright = await page.evaluate(() => {
    const video = document.querySelector('.stage video')
    return { width: video.videoWidth, height: video.videoHeight, turn: getComputedStyle(video).transform }
  })
  console.log(engine, 'upright', JSON.stringify(upright))
  assert.ok(upright.width < upright.height, 'portrait video opened sideways')
  await page.screenshot({ path: `.vitest-attachments/upright-${engine}.png` })
  console.log(engine, 'page errors', JSON.stringify(errors))
} finally {
  await browser.close()
  rmSync(folder, { recursive: true, force: true })
}
