/// <reference types="node" />
import type { Browser, BrowserContextOptions, Page } from 'playwright'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, firefox, webkit } from 'playwright'
import { afterAll, beforeAll, expect, inject } from 'vite-plus/test'

import { findChrome } from '../find-chrome'

const site = inject('site')
/** The folder the site is served from, whose files have the paths of their addresses. */
export const root = site.root
/** A folder of the test file that imports this, gone once it is done. */
export const work = mkdtempSync(join(tmpdir(), 'fkn-player-'))
export const fixture = (name: string) => join(import.meta.dirname, '../../public', name)
/** Chromium, or with MEDIA_PLAYER_APP_ENGINE=webkit Safari's engine on a Mac, where the tests of Chromium's own protocol fail. */
const engine = process.env.MEDIA_PLAYER_APP_ENGINE
let browser: Browser

beforeAll(async () => {
  if (engine === 'webkit') return
  browser = engine === 'firefox'
    ? await firefox.launch({ firefoxUserPrefs: { 'media.volume_scale': '0.0', 'media.autoplay.default': 0 } })
    : await chromium.launch({
      executablePath: findChrome(), headless: true, chromiumSandbox: true,
      args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
    })
}, 60_000)

afterAll(async () => {
  await browser?.close()
  rmSync(work, { recursive: true, force: true })
})

/** WebKit keeps no files in a private window, and gives every other profile the same ones. */
const webkitContext = async (options: BrowserContextOptions) => {
  const context = await webkit.launchPersistentContext(mkdtempSync(join(work, 'profile-')), options)
  const page = await context.newPage()
  await page.goto('/player.webmanifest')
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    for await (const name of (root as unknown as { keys: () => AsyncIterable<string> }).keys()) await root.removeEntry(name, { recursive: true })
    for (const { name } of await indexedDB.databases()) indexedDB.deleteDatabase(name!)
    localStorage.clear()
  })
  await page.close()
  return context
}

export const withPage = async (check: (page: Page) => Promise<void>, suffix = '', hasTouch = false) => {
  const options = { baseURL: site.url, viewport: { width: 1280, height: 800 }, hasTouch }
  const context = await (engine === 'webkit' ? webkitContext(options) : browser.newContext(options))
  // no FKN here: an empty page never answers, which is what a person offline has
  await context.route('https://fkn.app/**', route => route.fulfill({ contentType: 'text/html', body: '' }))
  const page = await context.newPage()
  const errors: string[] = []
  // WebKit tells of every request that was refused as of an error of the page
  page.on('pageerror', ({ message }) => { if (!message.endsWith(' due to access control checks.')) errors.push(message) })
  // or Playwright takes the pickers only while it waits for one, and a press right after that finds the browser's own
  page.on('filechooser', () => {})
  try {
    await page.goto('/' + suffix)
    await page.locator('.player-app').waitFor()
    await check(page)
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
}

/**
 * Opens the page again under Safari's rule for what starts by itself (iOS 26.5, 2026-12-23): an element that a press has
 * loaded or played, or that came to its source within 1 s after the end of another such one. That passes the right on.
 */
export const likeSafari = async (page: Page) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' })
    const allowed = new WeakSet<EventTarget>()
    let pressed = false
    let endedAt = -Infinity
    const allow = (element: HTMLMediaElement) => {
      if (pressed || performance.now() - endedAt < 1000) allowed.add(element)
    }
    for (const type of ['click', 'keydown']) {
      addEventListener(type, ({ isTrusted }) => {
        pressed ||= isTrusted
        setTimeout(() => { pressed = false })
      }, true)
    }
    addEventListener('ended', ({ target }) => { if (allowed.has(target!)) endedAt = performance.now() }, true)
    const { prototype } = HTMLMediaElement
    const { load, play } = prototype
    const src = Object.getOwnPropertyDescriptor(prototype, 'src')!
    Object.defineProperty(prototype, 'src', {
      ...src,
      set(this: HTMLMediaElement, url: string) {
        allow(this)
        src.set!.call(this, url)
      },
    })
    prototype.load = function () {
      allow(this)
      load.call(this)
    }
    prototype.play = function () {
      allow(this)
      return allowed.has(this) ? play.call(this) : Promise.reject(new DOMException('No tap', 'NotAllowedError'))
    }
  })
  await page.reload()
  await page.locator('.player-app').waitFor()
}

export const click = async (page: Page, name: string, root = 'body') =>
  page.locator(root).getByRole('button', { name, exact: true }).click()

/** Shows the controls again, over the player's title and then its picture. */
export const wake = async (page: Page) => {
  await page.mouse.move(80, 100)
  await page.mouse.move(145, 130)
}

export const playing = (page: Page) => page.waitForFunction(() => {
  const media = document.querySelector<HTMLMediaElement>('video, audio')
  return !!media && !media.paused && media.currentTime > 0
})

export const titles = (page: Page, root = '.browser') => page.locator(root + ' .title-block strong').allTextContents()

/** What the app has on disk. Poll it: waitForFunction takes the promise of an async check for a pass. */
export const stored = (page: Page, name: 'library' | 'history') => expect.poll(() => page.evaluate(async name => {
  const dir = await navigator.storage.getDirectory()
  try { return await (await (await dir.getFileHandle(name + '-v1.json')).getFile()).text() } catch { return '' }
}, name))

type Contents = Record<string, string | Buffer>

/** Files by path. A string starting with a slash names a fixture to copy, any other one is the content. */
export const writeFolder = (page: Page, name: string, contents: Contents) => page.evaluate(async ([name, files]) => {
  const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true })
  for (const [path, encoded] of files) {
    const parts = path.split('/')
    const file = parts.pop()!
    let dir = root
    for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true })
    const stream = await (await dir.getFileHandle(file, { create: true })).createWritable()
    await stream.write(encoded.startsWith('/') ? await (await fetch(encoded)).blob()
      : Uint8Array.from(atob(encoded.slice(1)), char => char.charCodeAt(0)))
    await stream.close()
  }
}, [name, Object.entries(contents).map(([path, data]): [string, string] =>
  [path, typeof data === 'string' && data.startsWith('/') ? data : '=' + Buffer.from(data).toString('base64')])] as const)

/** Supply the chosen directory only. Enumeration, reads and permissions still use browser handles. */
export const chooseFolder = async (page: Page, name: string, contents: Contents) => {
  await writeFolder(page, name, contents)
  await page.evaluate(async name => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(name)
    Object.assign(window, {
      showDirectoryPicker: ({ mode }: { mode: string }) => {
        if (mode !== 'read') throw new Error('Expected read-only access')
        return Promise.resolve(root)
      },
    })
  }, name)
  await click(page, 'Add folder', '.welcome')
  // it opens once it is scanned, whatever has been searched for or chosen by then
  await heading(page, name)
}

/** So many films by the names Film 1.mp4 and on. */
export const films = (count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => ['Film ' + (index + 1) + '.mp4', '/normalizer-aac.mp4']))
export const subtitle = '1\n00:00:00,000 --> 00:00:03,000\nHello there\n'

export const removeFiles = (page: Page, folder: string, names: string[]) => page.evaluate(async ([folder, names]) => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder)
  for (const name of names) await dir.removeEntry(name)
}, [folder, names] as const)

/** Chooses a folder through an input, as where a browser has no folder picker. */
export const pickFolder = async (page: Page, button: string, container: string, path: string) => {
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), click(page, button, container)])
  await picker.setFiles(path)
}

export const saved = (page: Page, text: string) => stored(page, 'library').toContain(text)
export const heading = (page: Page, name: string) => page.locator('h1').getByText(name, { exact: true }).waitFor()
/** The name of what is playing. */
export const current = (page: Page) => page.title().then(title => title.replace(' - FKN Player', ''))
export const nearEnd = (page: Page) => page.evaluate(() => {
  const video = document.querySelector('video')!
  video.currentTime = video.duration - 0.25
})

/** The smallest WAV that carries tags: an INFO list and silence, a byte for each sample. */
export const wave = (tags: Record<string, string>, samples = 8000, rate = 8000) => {
  const chunk = (id: string, body: Buffer) => {
    const head = Buffer.alloc(8)
    head.write(id)
    head.writeUInt32LE(body.length, 4)
    return Buffer.concat([head, body, Buffer.alloc(body.length % 2)])
  }
  const format = Buffer.alloc(16)
  format.writeUInt16LE(1, 0)
  format.writeUInt16LE(1, 2)
  format.writeUInt32LE(rate, 4)
  format.writeUInt32LE(rate, 8)
  format.writeUInt16LE(1, 12)
  format.writeUInt16LE(8, 14)
  const info = Object.entries(tags).map(([id, value]) => chunk(id, Buffer.from(value + '\0')))
  return chunk('RIFF', Buffer.concat([
    Buffer.from('WAVE'), chunk('fmt ', format), chunk('LIST', Buffer.concat([Buffer.from('INFO'), ...info])), chunk('data', Buffer.alloc(samples, 128)),
  ]))
}
