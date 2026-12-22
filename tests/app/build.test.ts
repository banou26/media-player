/// <reference types="node" />
import type { AddressInfo } from 'node:net'

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { chromium } from 'playwright'
import { build } from 'vite-plus'
import { afterAll, beforeAll, expect, it } from 'vite-plus/test'

import { findChrome } from '../find-chrome'

const root = join(import.meta.dirname, '../..')
const outDir = mkdtempSync(join(tmpdir(), 'fkn-player-build-'))
const keptPaths = () => [...readFileSync(join(outDir, '_headers'), 'utf8').matchAll(/^\/\S+/gm)].map(match => match[0])

beforeAll(() => build({
  root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir, emptyOutDir: true, copyPublicDir: false },
}), 60_000)
afterAll(() => rmSync(outDir, { recursive: true, force: true }))

it('keeps only files the build hashed for a year, by name and within the 100 rules Cloudflare reads', () => {
  const rules = readFileSync(join(outDir, '_headers'), 'utf8').trim().split(/\n(?=\/)/)
  const paths = rules.map(rule => rule.split('\n')[0])
  expect(rules.length).toBeLessThanOrEqual(100)
  expect(new Set(rules.map(rule => rule.split('\n').slice(1).join().trim()))).toEqual(new Set(['Cache-Control: public, max-age=31536000, immutable']))
  // A pattern would also match a name this build does not hold, which Cloudflare answers with the page itself.
  expect(paths.filter(path => !/^\/assets\/[^*]+-[\w-]{8}\.\w+$/.test(path) || !existsSync(join(outDir, path)))).toEqual([])
  const page = readFileSync(join(outDir, 'index.html'), 'utf8')
  const loaded = [...page.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map(match => match[1])
  expect(loaded.length).toBeGreaterThan(1)
  expect(paths).toEqual(expect.arrayContaining(loaded))
})

const TYPES: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' }

/** The site as Cloudflare serves it, which answers for a file it does not have with the page itself. */
const serveBuild = async () => {
  const kept = keptPaths()
  const site = { files: true, address: '' }
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url!, 'http://localhost')
    const file = join(outDir, pathname)
    if (pathname !== '/' && site.files && existsSync(file)) {
      return void response.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'cache-control': kept.includes(pathname) ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate',
      }).end(readFileSync(file))
    }
    const page = readFileSync(join(outDir, 'index.html'), 'utf8')
    response.writeHead(200, { 'content-type': 'text/html' }).end(site.files ? page : page.replace(/index-[\w-]+\.js/, 'index-replaced.js'))
  })
  await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
  site.address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  return Object.assign(site, { close: () => { server.closeAllConnections(); server.close() } })
}

it('still plays in a page that is open while the site gets another version, and offers to reload', async () => {
  const site = await serveBuild()
  const browser = await chromium.launch({
    executablePath: findChrome(), headless: true, chromiumSandbox: true,
    args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
  })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    await page.goto(site.address)
    const play = async (name: string) => {
      await page.locator('input[type=file]').first().setInputFiles(join(root, 'public', name))
      await page.waitForFunction(name => document.title.startsWith(name) && document.querySelector('video')!.currentTime > 0, name.split('.')[0]!)
    }
    await play('test-video.mkv')
    site.files = false
    await play('chapters.mkv')
    const notice = page.locator('.notifications').getByRole('button', { name: 'Reload' })
    expect(await notice.count()).toBe(0)

    await page.evaluate(() => {
      const now = Date.now
      Date.now = () => now() + 3_600_000
    })
    await play('languages.mkv')
    await notice.waitFor()
    site.files = true
    await Promise.all([page.waitForEvent('load'), notice.click()])
    await play('chapters.mkv')
    expect(await notice.count()).toBe(0)
  } finally {
    await browser.close()
    site.close()
  }
}, 60_000)
