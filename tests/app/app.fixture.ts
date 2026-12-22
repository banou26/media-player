/// <reference types="node" />
import type { Browser, Page } from 'playwright'
import type { ViteDevServer } from 'vite-plus'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite-plus'
import { afterAll, beforeAll, expect } from 'vite-plus/test'

import { findChrome } from '../find-chrome'

const root = join(import.meta.dirname, '../..')
/** A folder of the test file that imports this, gone once it is done. */
export const work = mkdtempSync(join(tmpdir(), 'fkn-player-'))
export const fixture = (name: string) => join(root, 'public', name)
let server: ViteDevServer
let browser: Browser

beforeAll(async () => {
  server = await createServer({
    root, configFile: join(root, 'vite.config.ts'), cacheDir: join(work, 'cache'),
    server: { host: '127.0.0.1', port: 0, hmr: false }, logLevel: 'silent',
  })
  await server.listen()
  browser = await chromium.launch({
    executablePath: findChrome(), headless: true, chromiumSandbox: true,
    args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
  })
}, 60_000)

afterAll(async () => {
  await browser?.close()
  await server?.close()
  rmSync(work, { recursive: true, force: true })
})

export const withPage = async (check: (page: Page) => Promise<void>, suffix = '', hasTouch = false) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch })
  // no FKN here: an empty page never answers, which is what a person offline has
  await context.route('https://fkn.app/**', route => route.fulfill({ contentType: 'text/html', body: '' }))
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(server.resolvedUrls!.local[0] + suffix)
    await page.locator('.player-app').waitFor()
    await check(page)
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
}

export const click = async (page: Page, name: string, root = 'body') =>
  page.locator(root).getByRole('button', { name, exact: true }).click()

/** What the app has on disk. Poll it: waitForFunction takes the promise of an async check for a pass. */
export const stored = (page: Page, name: 'library' | 'history') => expect.poll(() => page.evaluate(async name => {
  const dir = await navigator.storage.getDirectory()
  try { return await (await (await dir.getFileHandle(name + '-v1.json')).getFile()).text() } catch { return '' }
}, name))
