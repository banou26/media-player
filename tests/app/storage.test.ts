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
  await expect.poll(() => page.evaluate(() => new Promise<string>(resolve => {
    const opening = indexedDB.open('player-library')
    opening.onsuccess = () => {
      const reading = opening.result.transaction('documents').objectStore('documents').get('library-v1.json')
      reading.onsuccess = () => resolve(String(reading.result))
    }
  }))).toContain('Weekend')
  await open(page)
  expect(await playlist(page, 'Weekend').count()).toBe(1)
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
