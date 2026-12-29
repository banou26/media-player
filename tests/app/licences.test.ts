/// <reference types="node" />
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vite-plus/test'

import { click, root, withPage } from './app.fixture'

it('leaves the global frame shim and the non-commercial model out of the public build', () => {
  const files = readdirSync(join(root, 'assets'))
  const hasShim = files.filter(name => name.endsWith('.js')).some(name =>
    readFileSync(join(root, 'assets', name), 'utf8').includes('_rvfcpolyfillmap'))
  expect(hasShim).toBe(false)
  expect(files.filter(name => name.startsWith('flyhigh'))).toEqual([])
  expect(files.some(name => name.startsWith('cadence-video-'))).toBe(true)
})

it('credits software, worker libraries and fonts from the built site', () => {
  const licences = readFileSync(join(root, 'licenses/all.txt'), 'utf8')
  for (const name of ['react', 'jassub', 'lfa-ponyfill', 'libav-wasm', '@fkn/lib', 'FFmpeg', 'Noto Sans JP', 'Montserrat', 'Liberation Sans', 'Anime4K']) {
    expect(licences, name).toContain(name)
  }
  expect(licences).toContain('GNU LESSER GENERAL PUBLIC LICENSE')
  expect(licences).toContain('https://github.com/banou26/libav-wasm/tree/v')
  expect(licences).toContain('FFmpeg 9.1 (Cadence)')
  for (const file of ['ffmpeg-9.1.tar.xz', 'packets.c', 'avc.c', 'avc-bin.c', 'hevc.c', 'residual.c', 'build.sh', 'LICENSE.md', 'COPYING.LGPLv2.1']) {
    expect(licences).toContain('https://player.fkn.app/cadence/' + file)
  }
  expect(licences).not.toContain('rvfc-polyfill')
  expect(licences).not.toContain('node_modules/')
})

it('opens the licences from settings and finds a worker dependency on a phone', () => withPage(async page => {
  const requests: string[] = []
  page.on('request', request => { if (request.url().endsWith('/licenses/all.txt')) requests.push(request.url()) })
  await page.setViewportSize({ width: 360, height: 640 })
  await click(page, 'Show navigation')
  await click(page, 'Settings', 'nav')
  expect(requests).toHaveLength(0)
  await click(page, 'Licences', 'dialog')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('searchbox').fill('lfa-ponyfill')
  const item = dialog.locator('summary')
  await expect.poll(() => item.allTextContents()).toEqual([expect.stringMatching(/^lfa-ponyfill /)])
  await item.press('Enter')
  await dialog.locator('details[open] pre').filter({ hasText: 'Permission is hereby granted' }).waitFor()
  expect(requests).toHaveLength(1)
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await click(page, 'Back', 'dialog')
  await dialog.getByRole('heading', { name: 'Settings' }).waitFor()
}))

it('retries a failed licence request from the open dialog', () => withPage(async page => {
  let attempts = 0
  await page.route('**/licenses/all.txt', route => ++attempts === 1
    ? route.fulfill({ contentType: 'text/html', body: '<html>Missing</html>' })
    : route.continue())
  await click(page, 'Settings', 'nav')
  await click(page, 'Licences', 'dialog')
  await click(page, 'Try again', 'dialog')
  await page.locator('dialog summary').filter({ hasText: 'libav-wasm' }).waitFor()
  expect(attempts).toBe(2)
  await page.keyboard.press('Escape')
  expect(await page.locator('dialog[open]').count()).toBe(0)
}))
