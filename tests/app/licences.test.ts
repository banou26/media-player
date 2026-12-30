/// <reference types="node" />
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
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

const sources = [
  'ffmpeg-9.1.tar.xz', 'packets.c', 'avc.c', 'avc-bin.c', 'hevc.c', 'residual.c', 'boundaries.c',
  'paired.h', 'predict.awk', 'whole.h', 'macroblock.awk', 'build.sh', 'templates.sh', 'LICENSE.md', 'COPYING.LGPLv2.1',
]

it('offers the complete Cadence source for an offline rebuild, with the same inputs as the individual downloads', () => {
  const contents = unzipSync(readFileSync(join(root, 'cadence/decoder-source.zip')))
  const files = ['README.md', ...sources]
  expect(new Set(Object.keys(contents))).toEqual(new Set(files))
  for (const file of files) {
    const expected = readFileSync(join(import.meta.dirname, '../../decoder', file))
    expect(expected.equals(contents[file]!), file).toBe(true)
    expect(expected.equals(readFileSync(join(root, 'cadence', file))), file).toBe(true)
  }
})

it('ships the verified Cadence decoder even when an older binary has the same exports', () => {
  const file = readdirSync(join(root, 'assets')).find(name => name.startsWith('cadence-video-'))!
  const wasm = readFileSync(join(root, 'assets', file))
  expect(createHash('sha256').update(wasm).digest('hex')).toBe('16384aed09fd8c351f80cf7deacc159df23e9b37f60912e834362f5910f9fd9d')
  expect(wasm.equals(readFileSync(join(root, 'cadence/cadence-video.wasm')))).toBe(true)
})

it('marks both modified FFmpeg files when preparing the downloaded sources', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cadence-sources-'))
  try {
    const contents = unzipSync(readFileSync(join(root, 'cadence/decoder-source.zip')))
    for (const [name, bytes] of Object.entries(contents)) writeFileSync(join(dir, name), bytes)
    const edits = [
      ['libavcodec/h264_mc_template.c', 'macroblock.awk', 'whole_mb('],
      ['libavcodec/hevc/hevcdec.c', 'predict.awk', 'average_pair('],
    ] as const
    execFileSync('tar', ['-xf', 'ffmpeg-9.1.tar.xz', ...edits.map(([file]) => 'ffmpeg-9.1/' + file)], { cwd: dir })
    const cwd = join(dir, 'ffmpeg-9.1')
    execFileSync('bash', [join(dir, 'templates.sh')], { cwd })
    for (const [file, script, call] of edits) {
      const changed = readFileSync(join(cwd, file), 'utf8')
      expect(changed.split('\n')[0]).toContain('Modified by Cadence on 2026-12-30 using ' + script)
      expect(changed).toContain(call)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('credits software, worker libraries and fonts from the built site', () => {
  const licences = readFileSync(join(root, 'licenses/all.txt'), 'utf8')
  for (const name of ['react', 'jassub', 'lfa-ponyfill', 'libav-wasm', '@fkn/lib', 'FFmpeg', 'Noto Sans JP', 'Montserrat', 'Liberation Sans', 'Anime4K']) {
    expect(licences, name).toContain(name)
  }
  expect(licences).toContain('GNU LESSER GENERAL PUBLIC LICENSE')
  expect(licences).toContain('https://github.com/banou26/libav-wasm/tree/v')
  expect(licences).toContain('FFmpeg 9.1 (Cadence)')
  for (const file of ['decoder-source.zip', ...sources]) {
    expect(licences).toContain('https://player.fkn.app/cadence/' + file)
  }
  expect(licences).toContain('2026-12-30')
  expect(licences).toContain('libavcodec/h264_mc_template.c')
  expect(licences).toContain('libavcodec/hevc/hevcdec.c')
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
