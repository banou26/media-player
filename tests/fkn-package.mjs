import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { chromium } from 'playwright'

/** Exercise npm main inside FKN's cross-origin app frame without using the website HTML or its public folder. */
export const playPackage = async (root, entry, contents) => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.MEDIA_PLAYER_CHROME,
    chromiumSandbox: true,
    args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
  })
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
    page.setDefaultTimeout(20_000)
    const requests = new Set()
    const failures = []
    page.on('pageerror', error => failures.push(error.message))
    const host = 'https://host.test/'
    const app = 'https://player.test/'
    await page.route('**/*', async route => {
      const request = route.request()
      const url = request.url()
      if (url === host) {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><iframe width="1160" height="760" src="${app}" allow="autoplay; fullscreen"
            sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads"></iframe>`,
        })
      }
      if (url === app) {
        return route.fulfill({ contentType: 'text/html', body: `<!doctype html><body><script type="module" src="/${entry}"></script>` })
      }
      const path = decodeURIComponent(new URL(url).pathname.slice(1))
      if (!url.startsWith(app) || !Object.hasOwn(contents.files, path)) {
        failures.push(url)
        return route.abort()
      }
      requests.add(path)
      return route.fulfill({ contentType: contents.types[path], body: readFileSync(join(root, path)) })
    })
    await page.goto(host)
    const frame = page.frames().find(item => item.url() === app)
    assert.ok(frame)
    await frame.locator('.welcome').waitFor()
    await frame.waitForFunction(() => getComputedStyle(document.querySelector('.player-app')).display === 'grid')
    const button = name => frame.getByRole('button', { name, exact: true })
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button('Open files').click()])
    await picker.setFiles([resolve('public/normalizer-aac.mp4'), resolve('public/test-video.mkv')])
    await frame.waitForFunction(() => document.querySelector('video')?.currentTime > 0)
    await page.mouse.move(350, 180)
    await button('Next').click()
    await frame.waitForFunction(() => {
      const video = document.querySelector('video')
      return video?.duration < 10 && video.currentTime > 0 && video.videoWidth > 0
    })
    await page.mouse.move(260, 240)
    await button('Back to library').click()
    await button('Show queue').click()
    assert.equal(await frame.locator('.queued').count(), 2)
    await button('Save queue as playlist').click()
    await frame.locator('#playlist-name').fill('Package check')
    await frame.locator('dialog').getByRole('button', { name: 'Create playlist' }).click()
    await frame.locator('h1').getByText('Package check', { exact: true }).waitFor()
    assert.ok(requests.has('app/libav-worker.js'))
    assert.ok(requests.has('app/libav.wasm') || requests.has('app/libav-jspi.wasm'))
    assert.ok([...requests].some(path => path.endsWith('.css')))
    assert.deepEqual(failures, [])
  } finally {
    await browser.close()
  }
}
