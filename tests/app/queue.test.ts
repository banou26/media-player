/// <reference types="node" />
import type { Page } from 'playwright'

import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, it } from 'vite-plus/test'

import {
  chooseFolder, click, current, films, fixture, nearEnd, pickFolder, playing, removeFiles, saved, subtitle, titles,
  wake, wave, withPage, work, writeFolder,
} from './app.fixture'

const episode = join(work, 'Episode 10.mp4')
beforeAll(() => copyFileSync(fixture('test-video.mp4'), episode))

const said = (page: Page) => expect.poll(() => page.locator('.notifications').innerText(), { timeout: 20_000 })

const setSleepTimer = async (page: Page, choice: string) => {
  await wake(page)
  await page.locator('.control-bar button.settings').click()
  await page.locator('.popover > div').getByText('Sleep timer').click()
  await page.locator('.popover > div').getByText(choice).click()
  await page.keyboard.press('Escape')
}
/** Moves the clock on, at once or as the video ends, for all that reads it. */
const later = (page: Page, when: 'now' | 'ended') => page.evaluate(when => {
  const shift = () => {
    const now = Date.now
    Date.now = () => now() + 15 * 60_000
  }
  if (when === 'now') shift()
  else document.querySelector('video')!.addEventListener('ended', shift, { once: true })
}, when)

it('keeps one video alive while browsing, even beside the queue, then advances between same-size files', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles([episode, fixture('test-video.mp4')])
  await playing(page)
  await page.locator('video').evaluate(video => video.setAttribute('data-original', ''))
  await wake(page)
  await click(page, 'Back to library')
  await click(page, 'Show queue')
  expect(await page.locator('.queued').count()).toBe(2)
  expect(await page.locator('.stage').evaluate(node => getComputedStyle(node).overflow)).toBe('hidden')
  expect(await page.locator('video[data-original]').count()).toBe(1)
  await page.evaluate(() => {
    const video = document.querySelector('video')!
    video.currentTime = video.duration - 0.25
  })
  await page.locator('.queued[data-current=true] strong').getByText('test-video').waitFor()
  await playing(page)
  expect(await page.locator('video[data-original]').count()).toBe(0)
  await click(page, 'Expand player')
  await wake(page)
  await click(page, 'Previous', '.stage')
  await page.locator('.queued[data-current=true] strong').getByText('Episode 10').waitFor()
}))

it('is done with an entry of the queue that has scrolled away before it is let go', () => withPage(async page => {
  await chooseFolder(page, 'Shows', films(60))
  await click(page, 'Show queue')
  await click(page, 'Add all to queue')
  const takes = () => page.evaluate(() => !document.querySelector('.queue')!.dispatchEvent(
    new DragEvent('dragenter', { dataTransfer: new DataTransfer(), bubbles: true, cancelable: true })))
  const entry = (await page.locator('.queued').first().elementHandle())!
  const send = (type: string) => entry.evaluate((node, type) =>
    node.dispatchEvent(new DragEvent(type, { dataTransfer: new DataTransfer(), bubbles: true })), type)
  await send('dragstart')
  expect(await takes()).toBe(true)
  await page.locator('.queue-scroll').evaluate(list => { list.scrollTop = list.scrollHeight })
  await expect.poll(() => entry.evaluate(node => node.isConnected)).toBe(false)
  await send('dragend')
  expect(await takes()).toBe(false)
}))

it('renders a bounded part of a long queue and reorders by the absolute index at the end', () => withPage(async page => {
  const body = Array.from({ length: 1500 }, (_, index) =>
    '#EXTINF:5,Episode ' + (index + 1) + '\nhttps://media.example/' + index + '.mp4').join('\n')
  await page.route('**/large.m3u', route => route.fulfill({ status: 200, body }))
  await click(page, 'Open link', '.welcome')
  await page.fill('#media-url', new URL('/large.m3u', page.url()).href)
  await click(page, 'Open', 'dialog')
  await click(page, 'Add all to queue')
  await click(page, 'Show queue')
  expect(await page.locator('.queued').count()).toBeLessThan(40)
  expect(await page.locator('.queued').first().getAttribute('aria-setsize')).toBe('1500')
  await page.locator('.queue-scroll').evaluate(panel => { panel.scrollTop = panel.scrollHeight })
  await click(page, 'Queue actions for Episode 1500')
  await click(page, 'Move up', '.queue')
  expect(await page.locator('.queued strong').last().innerText()).toBe('Episode 1499')
  expect(await page.locator('.queued').count()).toBeLessThan(40)
}))

it('leaves a long queue where it is when an entry is removed, and shows the entry that plays next', () => withPage(async page => {
  await chooseFolder(page, 'Season', Object.fromEntries(Array.from({ length: 60 }, (_, index) => ['Episode ' + (index + 1) + '.mp4', '/test-video.mp4'])))
  await click(page, 'Play Episode 30.mp4')
  await playing(page)
  // it lasts five seconds, and the queue follows what plays
  await page.evaluate(() => document.querySelector('video')!.pause())
  await wake(page)
  await click(page, 'Show queue')
  const panel = page.locator('.queue-scroll')
  for (const [top, name] of [[0, 'Episode 3.mp4'], [2400, 'Episode 45.mp4']] as const) {
    await panel.evaluate((node, top) => { node.scrollTop = top }, top)
    await click(page, 'Queue actions for ' + name)
    await click(page, 'Remove from queue', '.queue')
    await panel.getByRole('button', { name: 'Play ' + name, exact: true }).waitFor({ state: 'detached' })
    expect(await panel.evaluate(node => node.scrollTop), name).toBe(top)
  }
  // Safari lays the list out before its rows
  const rows = await page.addStyleTag({ content: '.queued { display: none !important }' })
  expect(await panel.evaluate(node => node.scrollTop)).toBe(2400)
  await rows.evaluate(style => (style as Element).remove())

  await wake(page)
  await click(page, 'Next', '.stage')
  await page.locator('.queued[data-current=true] strong').getByText('Episode 31').waitFor()
  await click(page, 'Shuffle queue')
  expect(await panel.evaluate(node => node.scrollTop)).toBe(0)
}))

it('asks for the next film of a queue that the browser gives only after a tap', () => withPage(async page => {
  // Chrome 149 on Android: leave is for one file and until the page is loaded anew, and only a tap can give it again
  await page.addInitScript(() => {
    const given = new Set<string>()
    const { prototype } = FileSystemFileHandle
    const { getFile } = prototype
    Object.assign(prototype, {
      async queryPermission(this: FileSystemFileHandle) { return given.has(this.name) ? 'granted' : 'prompt' },
      async requestPermission(this: FileSystemFileHandle) {
        if (!navigator.userActivation.isActive) throw new DOMException('No tap', 'SecurityError')
        given.add(this.name)
        return 'granted'
      },
      async getFile(this: FileSystemFileHandle) {
        if (this.name.startsWith('Film') && !given.has(this.name)) throw new DOMException('Not given', 'NotAllowedError')
        return getFile.call(this)
      },
    })
    const showOpenFilePicker = async () => {
      const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle('Disk')
      const files = await Promise.all([1, 2, 3, 4].map(number => disk.getFileHandle('Film ' + number + '.mp4')))
      for (const { name } of files) given.add(name)
      return files
    }
    Object.assign(window, { showOpenFilePicker })
  })
  await writeFolder(page, 'Disk', films(4))
  await page.reload()
  await click(page, 'Open files', '.welcome')
  await playing(page)
  await saved(page, 'Film 4.mp4')
  await page.reload()
  await click(page, 'Videos', 'nav')
  await click(page, 'Play Film 1.mp4')
  await playing(page)
  await nearEnd(page)
  await page.locator('dialog').getByText('Play “Film 2.mp4”?').waitFor()
  await click(page, 'Play', 'dialog')
  await expect.poll(() => current(page)).toBe('Film 2')
  await playing(page)
  await nearEnd(page)
  await click(page, 'Cancel', 'dialog')
  await wake(page)
  await click(page, 'Next', '.stage')
  await expect.poll(() => current(page)).toBe('Film 3')
  await playing(page)
  await page.goBack()
  await click(page, 'New playlist', 'nav')
  await page.locator('#playlist-name').fill('Half a name')
  await nearEnd(page)
  await page.waitForFunction(() => document.querySelector('video')!.ended)
  await page.waitForTimeout(500)
  expect(await page.locator('#playlist-name').inputValue(), 'what was being typed').toBe('Half a name')
}))

it('does not start the next video once the time to sleep has come in between, and plays on by hand', () => withPage(async page => {
  await page.route('**/night.m3u', route => route.fulfill({
    status: 200, body: '#EXTM3U\n#EXTINF:5,One\n/test-video.mp4\n#EXTINF:60,Two\n/normalizer-aac.mp4\n#EXTINF:5,Three\n/normalizer-dialogue.wav',
  }))
  // slow to answer, with the player of the one before still there
  await page.route('**/normalizer-aac.mp4', async route => {
    await new Promise(resolve => setTimeout(resolve, 2500))
    await route.continue()
  }, { times: 1 })
  await click(page, 'Open link', '.welcome')
  await page.fill('#media-url', new URL('/night.m3u', page.url()).href)
  await click(page, 'Open', 'dialog')
  await click(page, 'Play One')
  await playing(page)
  await setSleepTimer(page, '15 minutes')
  await later(page, 'ended')
  await nearEnd(page)
  // so slow that the player at its end has long let go of the time
  await page.waitForFunction(() => document.querySelector('video')!.ended)
  await later(page, 'now')
  await expect.poll(() => current(page)).toBe('Two')
  const media = () => page.evaluate(() => {
    const { paused, currentTime, readyState } = document.querySelector<HTMLMediaElement>('.stage video, .stage audio')!
    return { ready: readyState > 2, paused, started: currentTime > 0 }
  })
  await expect.poll(media).toEqual({ ready: true, paused: true, started: false })
  await wake(page)
  await click(page, 'Play', '.stage')
  await playing(page)

  // the same for one the browser plays by itself, whose start is the app's
  await setSleepTimer(page, '15 minutes')
  await later(page, 'ended')
  await nearEnd(page)
  await expect.poll(() => current(page)).toBe('Three')
  await expect.poll(media).toEqual({ ready: true, paused: true, started: false })
  await wake(page)
  await click(page, 'Play', '.stage')
  await expect.poll(media).toEqual({ ready: true, paused: false, started: true })
}))

it('pauses in the middle of a video when it is time to sleep, once, and has forgotten a time that came with nothing open', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles([fixture('normalizer-aac.mp4'), fixture('test-video.mp4')])
  await playing(page)
  await page.evaluate(() => { document.querySelector('video')!.addEventListener('pause', () => { document.body.dataset.pauses = (document.body.dataset.pauses ?? '') + 'x' }) })
  await setSleepTimer(page, '15 minutes')
  await later(page, 'now')
  await expect.poll(() => page.evaluate(() => document.querySelector('video')!.paused)).toBe(true)
  await wake(page)
  await click(page, 'Play', '.stage')
  const from = await page.evaluate(() => document.querySelector('video')!.currentTime)
  await page.waitForFunction(from => document.querySelector('video')!.currentTime > from + 1.5, from)
  expect(await page.evaluate(() => document.body.dataset.pauses)).toBe('x')
  await nearEnd(page)
  await expect.poll(() => current(page)).toBe('test-video')
  await playing(page)

  await setSleepTimer(page, '30 minutes')
  await click(page, 'Close player')
  await later(page, 'now')
  await later(page, 'now')
  await click(page, 'Videos', 'nav')
  await click(page, 'Play normalizer-aac.mp4')
  await playing(page)
}))

it('stops at the end of an episode once, whether the next one or the same would follow', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles([episode, fixture('normalizer-aac.mp4'), fixture('test-video.mp4')])
  await playing(page)
  const atItsEnd = async (name: string) => {
    await page.waitForFunction(() => document.querySelector('video')!.ended)
    // long enough for another one to have come
    await page.waitForTimeout(700)
    expect([await current(page), await page.evaluate(() => document.querySelector('video')!.ended)]).toEqual([name, true])
  }
  await setSleepTimer(page, 'End of this episode')
  await nearEnd(page)
  await atItsEnd('Episode 10')

  // the next one ends as usual
  await wake(page)
  await click(page, 'Next', '.stage')
  await expect.poll(() => current(page)).toBe('normalizer-aac')
  await playing(page)
  await nearEnd(page)
  await expect.poll(() => current(page)).toBe('test-video')
  await playing(page)

  await wake(page)
  await click(page, 'Show queue')
  await click(page, 'Repeat off')
  await click(page, 'Repeat all')
  await setSleepTimer(page, 'End of this episode')
  await nearEnd(page)
  await atItsEnd('test-video')
  await page.evaluate(() => document.querySelector('video')!.addEventListener('ended', () => { document.body.dataset.round = 'over' }))
  await wake(page)
  await click(page, 'Replay', '.stage')
  await playing(page)
  await nearEnd(page)
  await page.locator('[data-round]').waitFor()
  await playing(page)
  expect(await current(page)).toBe('test-video')
}))

it('plays a film again as it was, with Repeat one', () => withPage(async page => {
  await page.addInitScript(() => Object.defineProperty(window, 'showOpenFilePicker', { value: undefined }))
  await page.reload()
  await page.locator('input[type=file]').setInputFiles(fixture('test-video.mp4'))
  await playing(page)
  await wake(page)
  await click(page, 'Show queue')
  await click(page, 'Repeat off')
  await click(page, 'Repeat all')
  await click(page, 'Close queue')
  await wake(page)
  await page.locator('.control-bar button.settings').click()
  await page.locator('.popover > div').getByText('Picture').click()
  await page.locator('.popover > div').getByText('Rotate').click()
  const tracks = page.locator('.control-bar button.subtitles')
  await tracks.click()
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), click(page, 'Open subtitles', '.popover')])
  await picker.setFiles({ name: 'Mine.srt', mimeType: '', buffer: Buffer.from('1\n00:00:00,000 --> 00:00:05,000\nHello\n') })
  /** How the picture lies, and which subtitles are on. */
  const state = async () => {
    await wake(page)
    if (!await page.locator('.track-list').count()) await tracks.click()
    return page.evaluate(() => [
      getComputedStyle(document.querySelector('video')!).transform,
      document.querySelector('.track-list [aria-pressed=true] .track-label')?.textContent,
    ])
  }
  await expect.poll(state).toEqual([expect.stringContaining('matrix'), 'Mine'])
  const before = await state()
  await page.evaluate(() => document.querySelector('video')!.addEventListener('ended', () => { document.body.dataset.round = 'over' }))
  await nearEnd(page)
  await page.waitForFunction(() => document.body.dataset.round && document.querySelector('video')!.currentTime < 3)
  await playing(page)
  expect(await state()).toEqual(before)
}))

it('closes the player for a removal only if what is removed plays by then', () => withPage(async page => {
  // slow to open
  await page.evaluate(() => {
    const { arrayBuffer } = Blob.prototype
    Blob.prototype.arrayBuffer = async function () {
      if (this instanceof File && this.name === 'normalizer-aac.srt') await new Promise(answer => Object.assign(window, { answer }))
      return arrayBuffer.call(this)
    }
  })
  const captions = join(work, 'normalizer-aac.srt')
  writeFileSync(captions, subtitle)
  await page.locator('input[type=file]').setInputFiles([fixture('chapters.mkv'), fixture('normalizer-aac.mp4'), captions, fixture('test-video.mp4')])
  await playing(page)
  await wake(page)
  await click(page, 'Back to library')
  await click(page, 'Videos', 'nav')
  const ask = async (name: string) => {
    await click(page, 'Actions for ' + name)
    await click(page, 'Remove from library')
  }
  await ask('chapters.mkv')
  await nearEnd(page)
  await page.locator('.notifications').getByText('Opening normalizer-aac.mp4').waitFor()
  await click(page, 'Remove', 'dialog')
  await page.evaluate(() => { (window as unknown as { answer: () => void }).answer() })
  await expect.poll(() => current(page)).toBe('normalizer-aac')
  await playing(page)

  await ask('test-video.mp4')
  await nearEnd(page)
  await expect.poll(() => current(page)).toBe('test-video')
  await click(page, 'Remove', 'dialog')
  await page.locator('.stage').waitFor({ state: 'detached' })
}))

it('goes on past files that are gone, empty, refused or broken, and stops once nothing in the queue plays', () => withPage(async page => {
  const film = readFileSync(fixture('test-video.mp4'))
  await chooseFolder(page, 'Songs', {
    '1.mp4': film, '2.mp4': film, '3.mp4': '', '4.wma': 'not a song', '5.mkv': 'not a film',
    '6.mp4': Buffer.from(film).fill(0, 40_000), '7.mkv': '/normalizer-flac.mkv', '8.mp4': film,
    // nothing came after their headers
    '9.wav': wave({}, 0), '10.mp4': film.subarray(0, film.indexOf('mdat') + 4),
  })
  await click(page, 'Play 1.mp4')
  await playing(page)
  await removeFiles(page, 'Songs', ['2.mp4'])
  await nearEnd(page)
  await said(page).toBe('Could not play “6.mp4”.')
  await expect.poll(() => current(page)).toBe('7')
  await playing(page)
  await removeFiles(page, 'Songs', ['7.mkv'])
  // as Safari has it, which does not tell that it is waiting then
  await page.evaluate(() => {
    const { get } = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'readyState')!
    Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
      get(this: HTMLMediaElement) { return this.seeking ? HTMLMediaElement.HAVE_ENOUGH_DATA : get!.call(this) },
    })
  })
  await nearEnd(page)
  await said(page).toBe('Could not play “7.mkv”.')
  await expect.poll(() => current(page)).toBe('8')
  await playing(page)

  await wake(page)
  await click(page, 'Show queue')
  await click(page, 'Repeat off')
  await writeFolder(page, 'Songs', { '2.mp4': film })
  await removeFiles(page, 'Songs', ['1.mp4', '6.mp4', '8.mp4'])
  await nearEnd(page)
  await expect.poll(() => current(page), { timeout: 20_000 }).toBe('2')
  await playing(page)
  await removeFiles(page, 'Songs', ['2.mp4'])
  await nearEnd(page)
  await said(page).toBe('Could not play “2.mp4”.')
  await said(page).toBe('')
  expect(await page.locator('dialog').count()).toBe(0)
}), 90_000)

it('leads with Next to what has failed once nothing else is left, and past what is gone for good', () => withPage(async page => {
  await chooseFolder(page, 'Songs', { '1.mp4': '/test-video.mp4', '2.mp4': '/test-video.mp4', '3.mp4': '/test-video.mp4' })
  await click(page, 'Play 1.mp4')
  await playing(page)
  await removeFiles(page, 'Songs', ['2.mp4', '3.mp4'])
  await nearEnd(page)
  await said(page).toBe('Could not play “3.mp4”.')
  await writeFolder(page, 'Songs', { '3.mp4': '/test-video.mp4' })
  await wake(page)
  await click(page, 'Next', '.stage')
  await said(page).toBe('Missing file: “2.mp4”')
  await click(page, 'Next', '.stage')
  await expect.poll(() => current(page), { timeout: 8000 }).toBe('3')
}))

it('goes on from a sound that ends before the browser has once told its time', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles(['1.wav', '2.wav'].map(name => ({ name, mimeType: 'audio/wav', buffer: wave({}, 400) })))
  await expect.poll(() => current(page), { timeout: 8000 }).toBe('2')
}))

it('waits for a link whose server is away, though the queue came to it by itself', () => withPage(async page => {
  let away = false
  await page.route('**/normalizer-flac.mkv', route => away ? route.abort() : route.continue())
  await page.route('**/links.m3u', route => route.fulfill({
    status: 200, body: '#EXTM3U\n#EXTINF:5,One\n/test-video.mp4\n#EXTINF:60,Two\n/normalizer-flac.mkv\n#EXTINF:5,Three\n/normalizer-aac.mp4',
  }))
  await click(page, 'Open link', '.welcome')
  await page.fill('#media-url', new URL('/links.m3u', page.url()).href)
  await click(page, 'Open', 'dialog')
  await click(page, 'Play One')
  await playing(page)
  await nearEnd(page)
  await expect.poll(() => current(page)).toBe('Two')
  await playing(page)
  away = true
  await nearEnd(page)
  await page.locator('.stage').getByText('Reading the video file failed').waitFor()
  // long enough for the next one to have come
  await page.waitForTimeout(700)
  expect(await current(page)).toBe('Two')
}))

it('says what is wrong with a file that was pressed, and asks for its folder only when that is gone', () => withPage(async page => {
  const film = readFileSync(fixture('test-video.mp4'))
  await chooseFolder(page, 'Songs', {
    '0.mp4': film.subarray(0, film.indexOf('mdat') + 4), '1.mp4': film, '2.mp4': '', '3.mp4': film, '4.mp4': film,
  })
  await click(page, 'Play 0.mp4')
  await said(page).toBe('Could not play “0.mp4”.')
  // long enough for the next one to have come
  await page.waitForTimeout(700)
  expect(await current(page)).toBe('0')
  await wake(page)
  await click(page, 'Close player')
  await click(page, 'Play 2.mp4')
  await said(page).toBe('Empty file: “2.mp4”')
  await click(page, 'Play 1.mp4')
  await playing(page)
  expect(await page.locator('.notifications').innerText()).toBe('')
  await removeFiles(page, 'Songs', ['3.mp4'])
  await wake(page)
  await click(page, 'Next', '.stage')
  await said(page).toBe('Empty file: “2.mp4”')
  await click(page, 'Next', '.stage')
  await said(page).toBe('Missing file: “3.mp4”')
  await click(page, 'Next', '.stage')
  await expect.poll(() => current(page)).toBe('4')
  expect(await page.locator('dialog').count()).toBe(0)

  await page.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry('Songs', { recursive: true }))
  await wake(page)
  await click(page, 'Previous', '.stage')
  await page.locator('dialog').getByText('Choose “Songs” to play this item.').waitFor()
}))

it('asks for a folder of an input again when a file is gone from it, but not for an empty file', () => withPage(async page => {
  const films = join(work, 'Films')
  mkdirSync(films)
  for (const name of ['Gone.mp4', 'Lost.mp4']) copyFileSync(fixture('test-video.mp4'), join(films, name))
  writeFileSync(join(films, 'Empty.mp4'), '')
  await page.addInitScript(() => Object.defineProperty(window, 'showDirectoryPicker', { value: undefined }))
  await page.reload()
  await pickFolder(page, 'Add folder', '.welcome', films)
  await click(page, 'Play Empty.mp4')
  await said(page).toBe('Empty file: “Empty.mp4”')
  rmSync(join(films, 'Gone.mp4'))
  await click(page, 'Play Gone.mp4')
  await page.locator('dialog').getByText('Choose “Films” to play this item.').waitFor()
  await click(page, 'Close dialog')
  // Firefox and Safari keep the size of a file that is gone
  await page.evaluate(() => { Blob.prototype.arrayBuffer = () => Promise.reject(new DOMException('', 'NotFoundError')) })
  await click(page, 'Play Lost.mp4')
  await page.locator('dialog').getByText('Choose “Films” to play this item.').waitFor()
}))

it('leaves the queue once the player is closed or something else is chosen', () => withPage(async page => {
  await chooseFolder(page, 'Songs', { '1.mp4': '/test-video.mp4', '2.mp4': '', '3.mp4': '/test-video.mp4', '4.mp4': '/test-video.mp4' })
  // slow to answer
  await page.evaluate(() => {
    const { getFileHandle } = FileSystemDirectoryHandle.prototype
    FileSystemDirectoryHandle.prototype.getFileHandle = async function (name, options) {
      if (name === '2.mp4') await new Promise(answer => Object.assign(window, { answer }))
      return getFileHandle.call(this, name, options)
    }
  })
  const answer = () => page.evaluate(() => { (window as unknown as { answer: () => void }).answer() })
  const opening = () => page.locator('.notifications').getByText('Opening 2.mp4').waitFor()
  await click(page, 'Play 1.mp4')
  await playing(page)
  await nearEnd(page)
  await opening()
  await wake(page)
  await click(page, 'Close player')
  await answer()
  await page.waitForTimeout(500)
  expect(await page.locator('.stage, .notifications > div').count()).toBe(0)

  await click(page, 'Play 1.mp4')
  await playing(page)
  await nearEnd(page)
  await opening()
  await wake(page)
  await click(page, 'Back to library')
  await click(page, 'Play 4.mp4')
  await answer()
  await expect.poll(() => current(page)).toBe('4')
  await page.waitForTimeout(500)
  expect([await current(page), await page.locator('.notifications').innerText()]).toEqual(['4', ''])
}))

it('plays again what is added to the queue after its turn, though the queue went on while it was chosen', () => withPage(async page => {
  await page.addInitScript(() => Object.defineProperty(window, 'showOpenFilePicker', { value: undefined }))
  await page.reload()
  const films = ['chapters.mkv', 'normalizer-aac.mp4', 'test-video.mp4'].map(fixture)
  await page.locator('input[type=file]').setInputFiles(films)
  await playing(page)
  await wake(page)
  await click(page, 'Show queue')
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), click(page, 'Add files to queue')])
  await nearEnd(page)
  await expect.poll(() => current(page)).toBe('normalizer-aac')
  await picker.setFiles(films[0])
  await expect.poll(() => titles(page, '.queue')).toEqual(['normalizer-aac', 'test-video', 'chapters'])
}))

it('lets go of a player closed in the middle of a read once the next item plays', () => withPage(async page => {
  // From the moment it is named, a file stops answering, as a slow drive or a big file would.
  await page.addInitScript(() => {
    const slice = Blob.prototype.slice
    Blob.prototype.slice = function (...range) {
      const part = slice.apply(this, range)
      if (this instanceof File && this.name === Reflect.get(window, 'stuck')) part.arrayBuffer = () => new Promise(() => {})
      return part
    }
  })
  await page.reload()
  const client = await page.context().newCDPSession(page)
  await page.locator('input[type=file]').setInputFiles([fixture('normalizer-flac.mkv'), fixture('test-video.mkv')])
  await playing(page)
  await page.evaluate(() => { Object.assign(window, { stuck: 'normalizer-flac.mkv', first: new WeakRef(document.querySelector('video')!) }) })
  // Long enough for the volume normalizer, its look ahead and the seek previews to have started.
  await page.waitForFunction(() => document.querySelector('video')!.currentTime > 1.5)
  // A seek cancels the read in progress too, and is left waiting for its own.
  await page.evaluate(() => { const video = document.querySelector('video')!; video.currentTime = video.duration - 5 })
  await page.waitForTimeout(700)
  await page.evaluate(() => { const video = document.querySelector('video')!; video.currentTime = video.duration / 2 })
  await page.waitForTimeout(700)
  await wake(page)
  await click(page, 'Next')
  await page.waitForFunction(() => document.title.startsWith('test-video'))
  await playing(page)
  await expect.poll(async () => {
    await client.send('HeapProfiler.collectGarbage')
    return page.evaluate(() => (window as unknown as { first: WeakRef<Element> }).first.deref() === undefined)
  }).toBe(true)
}))
