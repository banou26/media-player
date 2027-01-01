import type { Page } from 'playwright'

import { appendFileSync, copyFileSync, mkdirSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vite-plus/test'

import { chooseFolder, click, fixture, heading, playing, stored, titles, wake, wave, withPage, work } from './app.fixture'

const open = async (page: Page) => {
  await page.reload()
  await page.locator('.player-app').waitFor()
}
const inSidebar = (page: Page, name: string) => page.locator('nav').getByRole('button', { name, exact: true })
const dropOn = async (page: Page, target: string, path: string) => {
  const client = await page.context().newCDPSession(page)
  const { x, y, width, height } = (await page.locator(target).boundingBox())!
  const data = { items: [], files: [path], dragOperationsMask: 1 }
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
    await client.send('Input.dispatchDragEvent', { type, x: x + width / 2, y: y + height / 2, data })
  }
}

it('knows a folder that is added again, where the browser keeps no handle of it, but not another one of its name', () => withPage(async page => {
  const add = async (parent: string, names: string[], container: string) => {
    const folder = join(work, parent, 'Season 1')
    mkdirSync(folder, { recursive: true })
    for (const name of names) copyFileSync(fixture('test-video.mp4'), join(folder, name))
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), click(page, 'Add folder', container)])
    await picker.setFiles(folder)
    await page.locator('h1').getByText('Season 1', { exact: true }).waitFor()
    await page.locator('.notifications').getByText('Scanning').waitFor({ state: 'detached' })
  }
  await page.addInitScript(() => Object.defineProperty(window, 'showDirectoryPicker', { value: undefined }))
  await open(page)
  await add('One show', ['Pilot.mp4', 'Storm.mp4', 'Coast.mp4'], '.welcome')
  await stored(page, 'library').toContain('Coast.mp4')
  await open(page)
  // one file more and one less than before
  await add('One show, later', ['Pilot.mp4', 'Storm.mp4', 'Harbor.mp4'], 'nav')
  expect(await inSidebar(page, 'Season 1').count()).toBe(1)
  expect(await titles(page)).toEqual(['Harbor', 'Pilot', 'Storm'])
  await stored(page, 'library').toContain('Harbor.mp4')
  await open(page)
  await add('Another show', ['Pilot.mp4', 'Night.mp4', 'Lights.mp4'], 'nav')
  expect(await inSidebar(page, 'Season 1').count()).toBe(2)
  expect(await titles(page)).toEqual(['Lights', 'Night', 'Pilot'])
}))

it('adds a folder dropped on the queue or on a playlist to it, and opens one dropped anywhere else', () => withPage(async page => {
  const season = join(work, 'Season 2')
  mkdirSync(join(season, 'Extras'), { recursive: true })
  for (const name of ['Show 10.mp4', 'Show 9.mp4', 'Extras/Bloopers.mp4']) copyFileSync(fixture('test-video.mp4'), join(season, name))
  const files = ['Show 9', 'Show 10', 'Bloopers']
  await page.locator('input[type=file]').setInputFiles([fixture('normalizer-aac.mp4')])
  await playing(page)
  await wake(page)
  await click(page, 'Show queue')
  await dropOn(page, '.queue', season)
  await expect.poll(() => titles(page, '.queue')).toEqual(['normalizer-aac', ...files])
  await wake(page)
  await click(page, 'Back to library')

  await inSidebar(page, 'Season 2').waitFor()
  await click(page, 'New playlist', 'nav')
  await page.fill('#playlist-name', 'Weekend')
  await click(page, 'Create playlist', 'dialog')
  await heading(page, 'Weekend')
  await dropOn(page, '.browser', season)
  await expect.poll(() => titles(page)).toEqual(files)
  expect(await page.locator('h1').innerText()).toBe('Weekend')

  await click(page, 'Home', 'nav')
  await dropOn(page, '.browser', season)
  await page.locator('h1').getByText('Season 2', { exact: true }).waitFor()
}))

it('keeps a folder away that was removed while it was being scanned', () => withPage(async page => {
  await chooseFolder(page, 'Films', { 'One.mp4': '/test-video.mp4' })
  await inSidebar(page, 'Films').waitFor()
  await page.evaluate(() => {
    // a slow drive
    const { entries } = FileSystemDirectoryHandle.prototype
    const ready = Promise.withResolvers<void>()
    FileSystemDirectoryHandle.prototype.entries = async function* (this: FileSystemDirectoryHandle) {
      await ready.promise
      yield* entries.call(this)
    } as typeof entries
    Object.assign(window, { ready: ready.resolve })
  })
  await click(page, 'Refresh folder')
  const scanning = page.locator('.notifications').getByText('Scanning Films')
  await scanning.waitFor()
  await click(page, 'Folder options')
  await click(page, 'Remove folder')
  await click(page, 'Remove', 'dialog')
  await inSidebar(page, 'Films').waitFor({ state: 'detached' })
  await page.evaluate(() => { (Reflect.get(window, 'ready') as () => void)() })
  await scanning.waitFor({ state: 'detached' })
  expect(await inSidebar(page, 'Films').count()).toBe(0)
  await stored(page, 'library').not.toContain('One.mp4')
}))

it('deletes a playlist without the one that was made in another tab meanwhile', () => withPage(async page => {
  const create = async (tab: Page, name: string) => {
    await tab.locator('nav').getByRole('button', { name: /^(New|Create) playlist$/ }).click()
    await tab.locator('#playlist-name').fill(name)
    await click(tab, 'Create playlist', 'dialog')
  }
  const other = await page.context().newPage()
  await other.goto(page.url())
  await other.locator('.welcome').waitFor()
  await create(page, 'Weekend')
  await inSidebar(other, 'Weekend').waitFor()
  await click(page, 'Playlist options')
  await click(page, 'Delete playlist')
  await create(other, 'Monday')
  await inSidebar(page, 'Monday').waitFor()
  await click(page, 'Delete playlist', 'dialog')
  await inSidebar(other, 'Weekend').waitFor({ state: 'detached' })
  expect(await inSidebar(page, 'Monday').count()).toBe(1)
  expect(await inSidebar(other, 'Monday').count()).toBe(1)
}))

it('names the artists of a folder once it may be read again', () => withPage(async page => {
  await chooseFolder(page, 'Album', {
    'Track 1.wav': wave({ IART: 'Nadia Wells', INAM: 'Harbor' }), 'Track 2.wav': wave({ IART: 'Oslo Trio', INAM: 'Night' }),
  })
  await stored(page, 'library').toContain('Track 2.wav')
  // Chrome after a restart: a kept handle reads nothing until the person allows it again
  await page.addInitScript(() => {
    let allowed = false
    Object.assign(FileSystemHandle.prototype, {
      queryPermission: () => Promise.resolve(allowed ? 'granted' : 'prompt'),
      requestPermission: () => {
        allowed = true
        return Promise.resolve('granted')
      },
    })
    const { getFileHandle } = FileSystemDirectoryHandle.prototype
    FileSystemDirectoryHandle.prototype.getFileHandle = function (...args) {
      return this.name === 'Album' && !allowed ? Promise.reject(new DOMException('Not allowed', 'NotAllowedError')) : getFileHandle.apply(this, args)
    }
  })
  await open(page)
  await click(page, 'Music', 'nav')
  await click(page, 'Artists')
  const artists = () => page.locator('.music-browser .collections strong').allTextContents()
  await expect.poll(artists).toEqual(['Unknown artist'])
  await click(page, 'Tracks')
  await click(page, 'Play Track 1.wav')
  await playing(page)
  await wake(page)
  await click(page, 'Back to library')
  await click(page, 'Artists')
  await expect.poll(artists).toEqual(['Nadia Wells', 'Oslo Trio'])
}))

it('plays on in a film that is still being written to the disk', () => withPage(async page => {
  const film = join(work, 'Film.mkv')
  copyFileSync(fixture('normalizer-flac.mkv'), film)
  await dropOn(page, '.welcome', film)
  await playing(page)
  appendFileSync(film, 'more')
  // Chromium looks at the second of the last change
  utimesSync(film, new Date(), new Date(Date.now() + 5_000))
  await page.evaluate(() => { document.querySelector('video')!.currentTime = 55 })
  await page.waitForFunction(() => document.querySelector('video')!.currentTime > 55.2)
}))
