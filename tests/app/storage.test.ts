import type { Page } from 'playwright'

import { expect, it } from 'vite-plus/test'

import { click, stored, withPage } from './app.fixture'

const playlist = (page: Page, name: string) => page.locator('nav').getByRole('button', { name, exact: true })
const createPlaylist = async (page: Page, name: string) => {
  await page.locator('nav').getByRole('button', { name: /^(New|Create) playlist$/ }).click()
  await page.locator('#playlist-name').fill(name)
  await click(page, 'Create playlist', 'dialog')
  await playlist(page, name).waitFor()
}

const open = async (page: Page) => {
  await page.reload()
  await page.locator('.player-app').waitFor()
}

// Hold the commit after the contents have been written, before they replace the previous file.
const holdSave = async (page: Page) => {
  await page.evaluate(() => {
    const prototype = FileSystemFileHandle.prototype
    const create = Object.getOwnPropertyDescriptor(prototype, 'createWritable')!.value as typeof prototype.createWritable
    prototype.createWritable = async function (options) {
      const stream = await create.call(this, options)
      if (this.name !== 'library-v1.json') return stream
      prototype.createWritable = create
      const close = stream.close.bind(stream)
      stream.close = async () => {
        await new Promise<void>(resolve => { Object.assign(window, { finishWrite: resolve }) })
        await close()
      }
      return stream
    }
  })
  return () => page.evaluate(() => Reflect.get(window, 'finishWrite')())
}

it('finishes saving before a new playlist appears in either tab', () => withPage(async page => {
  const other = await page.context().newPage()
  await other.goto(page.url())
  await other.locator('.player-app').waitFor()
  const release = await holdSave(page)
  await click(page, 'New playlist', 'nav')
  await page.fill('#playlist-name', 'Weekend')
  await click(page, 'Create playlist', 'dialog')
  await page.waitForFunction(() => 'finishWrite' in window)
  expect(await page.getByRole('button', { name: 'Saving…' }).isDisabled()).toBe(true)
  expect(await playlist(page, 'Weekend').count()).toBe(0)
  expect(await playlist(other, 'Weekend').count()).toBe(0)
  await release()
  await playlist(page, 'Weekend').waitFor()
  await open(page)
  await playlist(page, 'Weekend').waitFor()
  await playlist(other, 'Weekend').waitFor()
  expect(await playlist(page, 'Weekend').count()).toBe(1)
  expect(await playlist(other, 'Weekend').count()).toBe(1)
}))

it('keeps a failed playlist save in its own tab and warns the viewer', () => withPage(async page => {
  const other = await page.context().newPage()
  await other.goto(page.url())
  await other.locator('.player-app').waitFor()
  await page.evaluate(() => {
    FileSystemFileHandle.prototype.createWritable = () => Promise.reject(new DOMException('Full', 'QuotaExceededError'))
  })
  await createPlaylist(page, 'Today')
  await page.locator('.notifications').getByText('Storage unavailable. Changes may be lost on reload.').waitFor()
  expect(await playlist(other, 'Today').count()).toBe(0)
  await open(page)
  expect(await playlist(page, 'Today').count()).toBe(0)
}))

it('finishes a rename before showing the new name and reloading it', () => withPage(async page => {
  await createPlaylist(page, 'Weekend')
  const release = await holdSave(page)
  await click(page, 'Playlist options')
  await click(page, 'Rename playlist')
  await page.fill('#playlist-name', 'Saturday')
  await click(page, 'Save', 'dialog')
  await page.waitForFunction(() => 'finishWrite' in window)
  expect(await playlist(page, 'Saturday').count()).toBe(0)
  await release()
  await playlist(page, 'Saturday').waitFor()
  await open(page)
  expect(await playlist(page, 'Saturday').count()).toBe(1)
  expect(await playlist(page, 'Weekend').count()).toBe(0)
}))

it('does not restore a pending playlist after the viewer clears the library', () => withPage(async page => {
  await createPlaylist(page, 'Earlier')
  const release = await holdSave(page)
  await click(page, 'Create playlist', 'nav')
  await page.fill('#playlist-name', 'Weekend')
  await click(page, 'Create playlist', 'dialog')
  await page.waitForFunction(() => 'finishWrite' in window)
  await page.keyboard.press('Escape')
  await click(page, 'Settings', 'nav')
  await click(page, 'Storage and privacy', 'dialog')
  await click(page, 'Clear library', 'dialog')
  await click(page, 'Clear library', 'dialog')
  await page.locator('.welcome').waitFor()
  await release()
  await stored(page, 'history').toBe('{}')
  await stored(page, 'library').toContain('"playlists":[]')
  expect(await playlist(page, 'Weekend').count()).toBe(0)
  await open(page)
  expect(await playlist(page, 'Weekend').count()).toBe(0)
}))

it('keeps a pending name reserved when the viewer closes and reopens the form', () => withPage(async page => {
  const release = await holdSave(page)
  await click(page, 'New playlist', 'nav')
  await page.fill('#playlist-name', 'Weekend')
  await click(page, 'Create playlist', 'dialog')
  await page.waitForFunction(() => 'finishWrite' in window)
  await click(page, 'Close', 'dialog')
  await click(page, 'New playlist', 'nav')
  expect(await page.locator('#playlist-name').isDisabled()).toBe(true)
  await release()
  await playlist(page, 'Weekend').waitFor()
  await page.fill('#playlist-name', 'Weekend')
  await page.getByText('This name is taken.').waitFor()
  await page.fill('#playlist-name', 'Monday')
  await click(page, 'Create playlist', 'dialog')
  await playlist(page, 'Monday').waitFor()
  await open(page)
  expect(await playlist(page, 'Weekend').count()).toBe(1)
  expect(await playlist(page, 'Monday').count()).toBe(1)
}))

it('opens where the browser lets a site store nothing', () => withPage(async page => {
  // as Firefox does with cookies blocked
  await page.addInitScript(() => {
    const refused = () => new DOMException('The operation is insecure.', 'SecurityError')
    window.BroadcastChannel = class { constructor() { throw refused() } } as unknown as typeof BroadcastChannel
    StorageManager.prototype.getDirectory = () => Promise.reject(refused())
    IDBFactory.prototype.open = () => { throw refused() }
  })
  await open(page)
  await page.getByText('Storage unavailable. Using this tab only.').waitFor()
  await createPlaylist(page, 'Weekend')
}))

it('keeps the library where a page cannot write files, and still has it once it can', () => withPage(async page => {
  // as Safari until version 26
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('updated')) Reflect.deleteProperty(FileSystemFileHandle.prototype, 'createWritable')
  })
  await open(page)
  await createPlaylist(page, 'Weekend')
  await open(page)
  expect(await playlist(page, 'Weekend').count()).toBe(1)
  await expect.poll(() => page.evaluate(() => new Promise<string>(resolve => {
    const opening = indexedDB.open('player-library')
    opening.onsuccess = () => {
      const reading = opening.result.transaction('documents').objectStore('documents').get('library-v1.json')
      reading.onsuccess = () => resolve(String(reading.result))
    }
  }))).toContain('Weekend')
  await page.evaluate(() => sessionStorage.setItem('updated', 'yes'))
  await open(page)
  expect(await playlist(page, 'Weekend').count()).toBe(1)
  await createPlaylist(page, 'Monday')
  await stored(page, 'library').toMatch(/Weekend.*Monday/)
}))

it('says that changes may be lost once the disk is full', () => withPage(async page => {
  await createPlaylist(page, 'Weekend')
  await stored(page, 'library').toContain('Weekend')
  const session = await page.context().newCDPSession(page)
  await session.send('Storage.overrideQuotaForOrigin', { origin: new URL(page.url()).origin, quotaSize: 1 })
  await createPlaylist(page, 'Monday')
  await page.locator('.notifications').getByText('Storage unavailable. Changes may be lost on reload.').waitFor()
  await stored(page, 'library').toContain('Weekend')
}))

it('opens with the whole library while another tab saves', () => withPage(async page => {
  await createPlaylist(page, 'Weekend')
  await stored(page, 'library').toContain('Weekend')
  await page.evaluate(async () => (await navigator.storage.getDirectory()).getFileHandle('swap', { create: true }))
  // Chrome lists the file it is about to swap in, which is gone a moment later, and a file that was replaced cannot be read.
  await page.addInitScript(() => {
    const { getFile } = FileSystemFileHandle.prototype
    let replaced = 2
    FileSystemFileHandle.prototype.getFile = async function () {
      if (this.name === 'swap') throw new DOMException('Gone', 'NotFoundError')
      const file = await getFile.call(this)
      return replaced-- > 0 ? Object.assign(file, { text: () => Promise.reject(new DOMException('Replaced', 'NotReadableError')) }) : file
    }
  })
  await open(page)
  expect(await playlist(page, 'Weekend').count()).toBe(1)
  expect(await page.getByText('Storage unavailable. Using this tab only.').count()).toBe(0)
}))
