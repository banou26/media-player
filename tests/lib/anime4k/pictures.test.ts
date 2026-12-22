/// <reference types="node" />
import type { Browser, Page } from 'playwright'
import type { ViteDevServer } from 'vite-plus'
import type { compare } from './compare'

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite-plus'
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { findChrome } from '../../find-chrome'

const root = join(import.meta.dirname, '../../..')
const cacheDir = mkdtempSync(join(tmpdir(), 'anime4k-'))
let server: ViteDevServer
let browser: Browser
let page: Page

beforeAll(async () => {
  server = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir, server: { host: '127.0.0.1', port: 0, hmr: false }, logLevel: 'silent' })
  await server.listen()
  // SwiftShader, so that a computer without a graphics card gives the same answer
  browser = await chromium.launch({
    executablePath: findChrome(), headless: true, chromiumSandbox: true, args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader'],
  })
  page = await browser.newPage()
  await page.goto(server.resolvedUrls!.local[0] + 'tests/fixtures/anime4k/picture.png')
  await page.addScriptTag({ type: 'module', content: "import { compare } from '/tests/lib/anime4k/compare.ts'; window.compare = compare" })
  await page.waitForFunction(() => 'compare' in window)
}, 60_000)

afterAll(async () => {
  await browser?.close()
  await server?.close()
  rmSync(cacheDir, { recursive: true, force: true })
})

describe('Anime4K', () => {
  it.each(['full', 'light'] as const)('draws the %s picture the original shaders draw in mpv', async quality => {
    const { largest, mean, psnr } = await page.evaluate(name => (window as unknown as { compare: typeof compare }).compare(name), quality)
    expect(largest).toBeLessThanOrEqual(2)
    expect(mean).toBeLessThan(0.25)
    expect(psnr).toBeGreaterThan(54)
  }, 60_000)

  it('is what scripts/anime4k.mjs makes of the original files, whose licence it carries', () => {
    execFileSync(process.execPath, ['scripts/anime4k.mjs', 'vendor/anime4k', 'src/lib/anime4k/networks.ts', '--check'], { cwd: root })
    const files = Object.fromEntries(['Clamp_Highlights', 'Restore_CNN_M', 'Restore_CNN_S', 'Upscale_CNN_x2_M', 'Upscale_CNN_x2_S'].map(name =>
      [name, createHash('sha256').update(readFileSync(join(root, `vendor/anime4k/Anime4K_${name}.glsl`))).digest('hex').slice(0, 16)]))
    // The script does not read the clamp or the last step of the upscaler, which are written by hand in renderer.ts.
    expect(files).toEqual({
      Clamp_Highlights: 'a2a9bf7fbc1d75d0', Restore_CNN_M: '67ea3ed26539e8de', Restore_CNN_S: '97c24dc370ab300c',
      Upscale_CNN_x2_M: '716e02098a68f0d6', Upscale_CNN_x2_S: '4c53ec2e287908f7',
    })
    expect(readFileSync(join(root, 'src/lib/anime4k/LICENSE'), 'utf8')).toContain('Copyright (c) 2019-2021 bloc97')
  })
})
