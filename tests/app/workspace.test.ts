/// <reference types="node" />
import type { Page, Request } from 'playwright'

import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, it } from 'vite-plus/test'

import { installPhoneBack } from '../phone-back'
import { chooseFolder, click, fixture, likeSafari, playing, stored, titles, wake, wave, withPage, work, writeFolder } from './app.fixture'

const folder = join(work, 'Shows')
const subtitle = '1\n00:00:00,000 --> 00:00:03,000\nHello there\n'

beforeAll(() => {
  const season = join(folder, 'Season 1')
  mkdirSync(season, { recursive: true })
  copyFileSync(fixture('normalizer-aac.mp4'), join(season, 'Episode 2.mp4'))
  copyFileSync(fixture('test-video.mp4'), join(season, 'Episode 10.mp4'))
  writeFileSync(join(season, 'Episode 2.en.srt'), subtitle)
  writeFileSync(join(season, 'Notes.txt'), 'Notes')
})

const pickFolder = async (page: Page, button: string, container: string, path = folder) => {
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), click(page, button, container)])
  await picker.setFiles(path)
}

const saved = (page: Page, text: string) => stored(page, 'library').toContain(text)

/** The player settings this browser remembers. */
const kept = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('player-settings') ?? '{}').device)

it('starts by itself what a person chooses, long after their press', () => withPage(async page => {
  await page.addInitScript(() => Object.defineProperty(window, 'showOpenFilePicker', { value: undefined }))
  await likeSafari(page)
  const choose = async (kind: string, name: string, press: () => Promise<void>) => {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), press()])
    await picker.setFiles(fixture(name))
    await page.locator('.stage ' + kind).waitFor({ state: 'attached' })
    await playing(page)
  }
  await choose('video', 'test-video.mkv', () => click(page, 'Open files', '.welcome'))
  await choose('audio', 'normalizer-dialogue.wav', () => page.keyboard.press('Control+o'))
}))

it('restores a playlist, its order and the playback position after reconnecting a snapshot folder', () => withPage(async page => {
  await page.addInitScript(() => Object.defineProperty(window, 'showDirectoryPicker', { value: undefined }))
  await likeSafari(page)
  await pickFolder(page, 'Add folder', '.welcome')
  await click(page, 'Season 1')
  const names = () => page.locator('.browser .media-link strong').allTextContents()
  expect(await names()).toEqual(['Episode 2', 'Episode 10'])
  expect(await page.locator('.browser .media-link small').first().textContent()).toContain('CC')
  await click(page, 'Save as playlist')
  await page.locator('#playlist-name').fill('Weekend')
  await click(page, 'Create playlist', 'dialog')
  await click(page, 'List view')
  await click(page, 'Actions for Episode 2.mp4')
  await click(page, 'Move down')
  expect(await names()).toEqual(['Episode 10', 'Episode 2'])
  await click(page, 'Play Episode 2.mp4')
  await playing(page)
  await page.evaluate(() => { document.querySelector('video')!.currentTime = 9 })
  await page.waitForFunction(() => {
    const video = document.querySelector('video')!
    return !video.seeking && video.currentTime >= 9
  })
  await wake(page)
  await click(page, 'Close player')
  await stored(page, 'history').toMatch(/"time":9/)
  await page.reload()
  await click(page, 'Weekend', 'nav')
  expect(await names()).toEqual(['Episode 10', 'Episode 2'])
  await click(page, 'Play Episode 2.mp4')
  await pickFolder(page, 'Choose folder', 'dialog')
  await playing(page)
  await page.waitForFunction(() => document.querySelector('video')!.currentTime >= 9)
  await wake(page)
  await click(page, 'Show queue')
  expect(await page.locator('.queued strong').allTextContents()).toEqual(['Episode 10', 'Episode 2'])
}))

it('still says what it skipped once the rest plays', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles([fixture('test-video.mp4'), join(folder, 'Season 1', 'Notes.txt')])
  await page.waitForFunction(() => !!document.querySelector('.stage video')
    && document.querySelector('.notifications')!.textContent === 'Skipped 1 unsupported file')
}))

it('keeps one video alive while browsing, even beside the queue, then advances between same-size files', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles([join(folder, 'Season 1', 'Episode 10.mp4'), fixture('test-video.mp4')])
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

const removeFiles = (page: Page, folder: string, names: string[]) => page.evaluate(async ([folder, names]) => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder)
  for (const name of names) await dir.removeEntry(name)
}, [folder, names] as const)

const said = (page: Page) => expect.poll(() => page.locator('.notifications').innerText(), { timeout: 20_000 })
const heading = (page: Page, name: string) => page.locator('h1').getByText(name, { exact: true }).waitFor()

it('browses a real directory handle after reload and refreshes it without writing to the originals', () => withPage(async page => {
  await chooseFolder(page, 'Videos on disk', { 'Short.mp4': '/test-video.mp4' })
  await page.locator('.browser .media-link').waitFor()
  await saved(page, 'Short.mp4')
  await page.reload()
  await click(page, 'Videos on disk', 'nav')
  await click(page, 'Play Short.mp4')
  await playing(page)
  await wake(page)
  await click(page, 'Full screen')
  await page.waitForFunction(() => !!document.fullscreenElement)
  await wake(page)
  await click(page, 'Browse library')
  await page.mouse.move(650, 210)
  await click(page, 'Show queue', '.stage')
  expect(await page.locator('.library').isVisible()).toBe(true)
  expect(await page.locator('.queue').isVisible()).toBe(true)
  expect(await page.evaluate(() => document.fullscreenElement?.className)).toBe('player-app')
  await click(page, 'Close queue')
  await page.mouse.move(600, 235)
  await click(page, 'Close player')
  await page.waitForFunction(() => !document.fullscreenElement)
  await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Videos on disk')
    await dir.getFileHandle('Second.mp4', { create: true })
  })
  await click(page, 'Refresh folder')
  await page.getByRole('button', { name: 'Play Second.mp4' }).waitFor()
  await click(page, 'Folder options')
  await click(page, 'Remove folder')
  await click(page, 'Remove', 'dialog')
  await page.locator('.welcome').waitFor()
  expect(await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Videos on disk')
    return (await (await dir.getFileHandle('Short.mp4')).getFile()).size
  })).toBeGreaterThan(1000)
}))

it('drops media with its subtitles, edits the queue independently, and keeps keyboard input in search', () => withPage(async page => {
  await page.evaluate(async contents => {
    const clip = await (await fetch('/normalizer-aac.mp4')).blob()
    const data = new DataTransfer()
    data.items.add(new File([clip], 'Day.mp4'))
    data.items.add(new File([contents], 'Day.en.srt'))
    data.items.add(new File([clip], 'Night.mp4'))
    document.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }))
  }, subtitle)
  await playing(page)
  await wake(page)
  await click(page, 'Back to library')
  await click(page, 'Videos', 'nav')
  await click(page, 'Show queue')
  expect(await page.locator('.browser .media-link small').first().textContent()).toContain('CC')
  await page.keyboard.press('/')
  await page.keyboard.type('night q')
  expect(await page.locator('#library-search').inputValue()).toBe('night q')
  expect(await page.locator('.queue').isVisible()).toBe(true)
  await page.keyboard.press('Escape')
  await page.locator('.queue .queued').nth(1).dragTo(page.locator('.queue .queued').first())
  expect(await page.locator('.queued strong').allTextContents()).toEqual(['Night', 'Day'])
  await click(page, 'Save queue as playlist')
  await page.locator('#playlist-name').fill('In order')
  await click(page, 'Create playlist', 'dialog')
  await click(page, 'Clear queue')
  expect(await page.locator('.queued strong').allTextContents()).toEqual(['Day'])
  expect(await page.locator('.browser .media-link strong').allTextContents()).toEqual(['Night', 'Day'])
  await click(page, 'Close queue')
  await page.locator('.browser .media-item').first().dragTo(page.locator('.browser .media-item').last())
  expect(await page.locator('.browser .media-link strong').allTextContents()).toEqual(['Day', 'Night'])
}))

it('puts what a finger carries where it is let go, an entry of the queue as well as a card', () => withPage(async page => {
  /** As Chrome 149 on Android: a type of the page's own is not named before the end, and a finger that stops sends no dragover. */
  const carry = (from: string, to: string) => page.evaluate(([from, to]) => {
    const [source, target] = [from, to].map(selector => document.querySelector(selector)!)
    const [kept, seen] = [new DataTransfer(), new DataTransfer()]
    const send = (node: Element, type: string, dataTransfer: DataTransfer) =>
      node.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }))
    send(source, 'dragstart', kept)
    if (!send(target, 'dragenter', seen)) send(target, 'drop', seen)
    send(source, 'dragend', kept)
  }, [from, to])
  await chooseFolder(page, 'Shows', films(3))
  await click(page, 'New playlist', 'nav')
  await page.locator('#playlist-name').fill('Weekend')
  await click(page, 'Create playlist', 'dialog')
  await click(page, 'Shows', 'nav')
  await click(page, 'Show queue')
  const queue = () => titles(page, '.queue')
  for (const film of ['1', '2', '3']) await carry('.media-item:nth-child(' + film + ')', '.queue')
  await expect.poll(queue).toEqual(['Film 1', 'Film 2', 'Film 3'])
  await carry('.queued:nth-child(3)', '.queued:nth-child(1)')
  await expect.poll(queue).toEqual(['Film 3', 'Film 1', 'Film 2'])
  for (const film of ['2', '1']) await carry('.media-item:nth-child(' + film + ')', '[title=Weekend]')
  await click(page, 'Weekend', 'nav')
  await expect.poll(() => titles(page)).toEqual(['Film 2', 'Film 1'])
  await carry('.media-item:nth-child(2)', '.media-item:nth-child(1)')
  await expect.poll(() => titles(page)).toEqual(['Film 1', 'Film 2'])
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

it('points to Add folder where a folder cannot be dropped, and opens the files dropped with it', () => withPage(async page => {
  await page.evaluate(() => { Reflect.deleteProperty(DataTransferItem.prototype, 'getAsFileSystemHandle') })
  const client = await page.context().newCDPSession(page)
  const drop = async (...files: string[]) => {
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await client.send('Input.dispatchDragEvent', { type, x: 700, y: 400, data: { items: [], files, dragOperationsMask: 1 } })
    }
  }
  const notice = () => expect.poll(() => page.locator('.notifications').innerText(), { timeout: 8000 })
  await drop(folder)
  await notice().toBe('Choose a folder with Add folder.')
  await drop(folder, fixture('test-video.mp4'))
  await expect.poll(() => current(page), { timeout: 8000 }).toBe('test-video')
  await notice().toBe('Choose a folder with Add folder.')
}))

it('imports an M3U without loading its entries, then plays a range link and exports only reusable URLs', () => withPage(async page => {
  const requests: string[] = []
  page.on('request', request => {
    if (request.url().includes('normalizer-aac.mp4')) requests.push(request.url())
  })
  await page.route('**/channel.m3u', route => route.fulfill({
    status: 200, body: '#EXTM3U\n#EXTINF:60,Session\n/normalizer-aac.mp4\n/normalizer-aac.mp4?transient=1',
  }))
  await click(page, 'Open link', '.welcome')
  await page.fill('#media-url', new URL('/channel.m3u', page.url()).href)
  await click(page, 'Open', 'dialog')
  await page.getByRole('button', { name: 'Play Session' }).waitFor()
  expect(requests).toHaveLength(0)
  await click(page, 'Play Session')
  await playing(page)
  expect(requests.length).toBeGreaterThan(0)
  await wake(page)
  await click(page, 'Back to library')
  await click(page, 'Playlist options')
  const [download] = await Promise.all([page.waitForEvent('download'), click(page, 'Export M3U8')])
  expect(download.suggestedFilename()).toBe('channel.m3u8')
  const data = readFileSync(await download.path(), 'utf8')
  expect(data).toContain('#EXTINF:-1,Session')
  expect(data).not.toContain('transient')
  await page.reload()
  await click(page, 'channel', 'nav')
  expect(await page.locator('.browser .media-link strong').allTextContents()).toEqual(['Session'])
}))

it('fits phone widths and provides a touch route for creating, renaming and removing an empty playlist', () => withPage(async page => {
  await page.setViewportSize({ width: 360, height: 690 })
  await click(page, 'Show navigation')
  await click(page, 'New playlist', 'nav')
  await page.locator('#playlist-name').fill('Phone playlist')
  await click(page, 'Create playlist', 'dialog')
  expect(await page.locator('h1').innerText()).toBe('Phone playlist')
  await click(page, 'Playlist options')
  await click(page, 'Rename playlist')
  await page.locator('#playlist-name').fill('Another playlist with a much longer name')
  await click(page, 'Save', 'dialog')
  expect(await page.locator('h1').innerText()).toContain('Another playlist')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
  await click(page, 'Playlist options')
  await click(page, 'Delete playlist')
  await click(page, 'Delete playlist', 'dialog')
  await page.locator('.welcome').waitFor()
}))

it('keeps direct source links playable without writing their URLs into saved history', () => withPage(async page => {
  await playing(page)
  await page.reload()
  await playing(page)
  await wake(page)
  await click(page, 'Close player')
  await page.goto('/')
  await page.locator('.welcome').waitFor()
  expect(await page.locator('.media-item').count()).toBe(0)
}, '?src=/test-video.mp4?temporary=yes'))

it('keeps the chosen mute, volume and speed through video, music and video again', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles([
    fixture('normalizer-aac.mp4'), fixture('normalizer-dialogue.wav'), fixture('test-video.mp4'),
  ])
  await playing(page)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('m')
  await page.evaluate(() => { document.querySelector('video')!.playbackRate = 1.5 })
  const sound = () => page.evaluate(() => {
    const media = document.querySelector<HTMLMediaElement>('.stage video, .stage audio')!
    return { volume: media.volume, muted: media.muted, rate: media.playbackRate }
  })
  const chosen = await sound()
  expect(chosen.muted).toBe(true)
  expect(chosen.volume).toBeLessThan(1)
  await wake(page)
  await click(page, 'Next')
  await page.waitForFunction(() => (document.querySelector('audio')?.currentTime ?? 0) > 0)
  expect(await sound()).toEqual(chosen)
  await page.evaluate(() => { document.querySelector('audio')!.playbackRate = 1.25 })
  await wake(page)
  await click(page, 'Next')
  await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 0)
  expect(await sound()).toEqual({ ...chosen, rate: 1.25 })
}))

it('keeps a speed chosen while the file is still opening', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles(fixture('test-video.mp4'))
  await page.locator('.stage video').waitFor({ state: 'attached' })
  const speed = () => page.evaluate(() => {
    const { src, playbackRate } = document.querySelector('video')!
    return { opened: !!src, playbackRate }
  })
  expect(await speed()).toEqual({ opened: false, playbackRate: 1 })
  await page.evaluate(() => { document.querySelector('video')!.playbackRate = 1.5 })
  await playing(page)
  expect(await speed()).toEqual({ opened: true, playbackRate: 1.5 })
}, '?readDelay=300'))

it('accepts a batch of handles in one installed-app launch without a second picker, in the order of their names', () => withPage(async page => {
  const manifest = await (await page.request.get(new URL('/player.webmanifest', page.url()).href)).json()
  expect(manifest.start_url).toBe('/')
  expect(manifest.file_handlers[0].accept['video/mp4']).toContain('.mp4')
  await page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory()
    const data = await (await fetch('/normalizer-aac.mp4')).blob()
    for (const name of ['Part 2.mp4', 'Part 10.mp4']) {
      const handle = await dir.getFileHandle(name, { create: true })
      const writable = await handle.createWritable()
      await writable.write(data)
      await writable.close()
    }
  })
  await page.addInitScript(() => {
    Object.defineProperty(window, 'launchQueue', {
      value: {
        setConsumer: async (consume: (files: { files: FileSystemFileHandle[] }) => void) => {
          const dir = await navigator.storage.getDirectory()
          consume({ files: [await dir.getFileHandle('Part 10.mp4'), await dir.getFileHandle('Part 2.mp4')] })
        },
      },
    })
  })
  await page.reload()
  await playing(page)
  await wake(page)
  await click(page, 'Show queue')
  expect(await page.locator('.queued strong').allTextContents()).toEqual(['Part 2', 'Part 10'])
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

it('selects existing library items for a playlist and clears all saved references on request, but no choice of settings', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles([fixture('normalizer-aac.mp4'), fixture('test-video.mkv')])
  await playing(page)
  await wake(page)
  await click(page, 'Back to library')
  await click(page, 'New playlist', 'nav')
  await page.locator('#playlist-name').fill('Local picks')
  await page.locator('summary').click()
  await page.getByLabel('Find media').fill('normalizer')
  await page.getByRole('checkbox').check()
  await click(page, 'Create playlist', 'dialog')
  expect(await page.locator('.browser .media-link strong').allTextContents()).toEqual(['normalizer-aac'])
  await click(page, 'Add from library')
  await page.getByRole('checkbox').check()
  await click(page, 'Add selected (1)')
  expect(await page.locator('.browser .media-link strong').allTextContents()).toEqual(['normalizer-aac', 'test-video'])
  await click(page, 'List view')
  await click(page, 'Videos', 'nav')
  await click(page, 'Sort by')
  await click(page, 'Recently added')
  await click(page, 'Settings', 'nav')
  await page.getByRole('switch', { name: 'Remember playback progress' }).uncheck()
  await click(page, 'Storage and privacy', 'dialog')
  await click(page, 'Clear library', 'dialog')
  await click(page, 'Cancel', 'dialog')
  expect(await page.locator('.browser .media-link').count()).toBe(2)
  await click(page, 'Settings', 'nav')
  await click(page, 'Storage and privacy', 'dialog')
  await click(page, 'Clear library', 'dialog')
  await click(page, 'Clear library', 'dialog')
  await page.locator('.welcome').waitFor()
  await saved(page, '"media":[],"folders":[],"playlists":[],"queue":[],"favorites":[],"grid":false,"keepHistory":false,"sort":"added"')
  await stored(page, 'history').toBe('{}')
  await page.reload()
  await page.locator('.welcome').waitFor()
  expect(await page.locator('.nav-item').allTextContents()).not.toContain('Local picks')
}))

/** What has the focus, by its name. */
const focused = (page: Page) => expect.poll(() => page.evaluate(() => {
  const { ariaLabel, textContent, nodeName } = document.activeElement!
  return nodeName === 'BODY' ? '' : ariaLabel ?? textContent
}))
const press = (page: Page, name: string, root = 'body') =>
  page.locator(root).getByRole('button', { name, exact: true }).first().press('Enter')

it('gives the focus back to what opened a dialog, and to its title at the next step', () => withPage(async page => {
  await click(page, 'Settings', 'nav')
  await click(page, 'Storage and privacy', 'dialog')
  await focused(page).toBe('Storage and privacy')
  await page.keyboard.press('Escape')
  await focused(page).toBe('Settings')
  await click(page, 'Add media')
  await click(page, 'Open link', '.menu')
  await click(page, 'Close dialog')
  await focused(page).toBe('Add media')
}))

const films = (count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => ['Film ' + (index + 1) + '.mp4', '/normalizer-aac.mp4']))

it('has the keyboard back at its film, on the same button of the next one, and beside an entry that is gone', () => withPage(async page => {
  await chooseFolder(page, 'Shows', films(3))
  await press(page, 'Play Film 2.mp4')
  await playing(page)
  await page.keyboard.press('Escape')
  await focused(page).toBe('Play Film 2.mp4')
  await press(page, 'Close player')
  await focused(page).toBe('Play Film 2.mp4')

  await press(page, 'Play Film 1.mp4')
  await playing(page)
  await press(page, 'Next', '.stage')
  await expect.poll(() => current(page)).toBe('Film 2')
  await focused(page).toBe('Next')
  await page.keyboard.press('Enter')
  await expect.poll(() => current(page)).toBe('Film 3')
  await focused(page).toMatch(/^(Play|Pause)$/)
  await Promise.all([page.context().waitForEvent('page'), press(page, 'Picture in picture')])
  await press(page, 'Exit picture in picture')
  await focused(page).toMatch(/^(Play|Pause)$/)

  await press(page, 'Browse library', '.stage')
  await focused(page).toBe('Play Film 3.mp4')
  await page.keyboard.press('Escape')
  await focused(page).toBe('Browse library')
  await press(page, 'Show queue', '.stage')
  await focused(page).toBe('Play Film 3.mp4')
  await page.keyboard.press('Escape')
  await focused(page).toBe('Show queue')
  await page.keyboard.press('Enter')
  await press(page, 'Queue actions for Film 1.mp4')
  await press(page, 'Remove from queue', '.menu:popover-open')
  await focused(page).toBe('Play Film 2.mp4')
  await page.keyboard.press('Escape')
  await focused(page).toBe('Show queue')
  await press(page, 'Close player')

  await press(page, 'List view')
  await press(page, 'Favorite Film 1.mp4')
  await press(page, 'Favorite Film 3.mp4')
  await press(page, 'Favorites', 'nav')
  await press(page, 'Unfavorite Film 1.mp4')
  await focused(page).toBe('Play Film 3.mp4')
  await page.locator('#library-search').fill('film')
  await press(page, 'Clear search')
  await focused(page).toBe('Search library')
}))

it('stays at its entry in a long queue, however far that is scrolled away', () => withPage(async page => {
  await chooseFolder(page, 'Shows', films(60))
  await click(page, 'Play Film 40.mp4')
  await playing(page)
  await page.evaluate(() => document.querySelector('video')!.pause())
  await page.keyboard.press('q')
  await focused(page).toBe('Play Film 40.mp4')
  const panel = page.locator('.queue-scroll')
  for (const top of [1320, 720, 0, 2400]) {
    await panel.evaluate((node, top) => { node.scrollTop = top }, top)
    await panel.getByRole('button', { name: `Play Film ${top / 60 + 5}.mp4` }).waitFor()
    expect(await panel.evaluate(node => node.scrollTop)).toBe(top)
    await focused(page).toBe('Play Film 40.mp4')
    expect(await page.locator('.queued').count()).toBeLessThan(40)
  }
}))

it('moves for keys only, also where the browser would show it after a touch', () => withPage(async page => {
  // as Safari answers
  await page.evaluate(() => {
    const { matches } = Element.prototype
    Element.prototype.matches = function (this: Element, selector: string) {
      return selector === ':focus-visible' ? this === document.activeElement : matches.call(this, selector)
    } as typeof matches
  })
  await chooseFolder(page, 'Shows', films(2))
  await page.getByRole('button', { name: 'Play Film 1.mp4', exact: true }).tap()
  await playing(page)
  await wake(page)
  await page.getByRole('button', { name: 'Back to library', exact: true }).tap()
  await page.locator('[data-expanded=false]').waitFor()
  await focused(page).toBe('')
}, '', true))

it('takes no notice of a title that the mouse has left', () => withPage(async page => {
  await chooseFolder(page, 'Shows', { 'One/A.mp4': '/test-video.mp4' })
  await press(page, 'One')
  await focused(page).toBe('One')
  const { x, y, width, height } = (await page.locator('.browser').boundingBox())!
  await page.mouse.click(x + width / 2, y + height - 10)
  await focused(page).toBe('')
  // by script, which moves the focus no more than the mouse does in Safari
  await page.getByRole('button', { name: 'List view' }).evaluate(button => (button as HTMLElement).click())
  await page.locator('.browser .rows').waitFor()
}))

it('opens the navigation of a narrow page under the keyboard, and closes it once that moves on', () => withPage(async page => {
  await page.setViewportSize({ width: 640, height: 400 })
  await chooseFolder(page, 'Shows', { 'One/A.mp4': '/test-video.mp4', 'Two/B.mp4': '/test-video.mp4' })
  await press(page, 'One')
  await heading(page, 'One')
  await focused(page).toBe('One')
  const open = page.locator('.sidebar[data-open=true]')
  await press(page, 'Show navigation')
  await focused(page).toBe('Shows')
  await page.keyboard.press('Escape')
  await focused(page).toBe('Show navigation')
  await page.keyboard.press('Enter')
  await page.locator('.nav-bottom').getByRole('button', { name: 'Library shortcuts' }).focus()
  await page.keyboard.press('Tab')
  await open.waitFor({ state: 'detached' })
  await focused(page).toBe('Show navigation')

  const expanded = expect.poll(() => page.getByRole('button', { name: 'Add media' }).getAttribute('aria-expanded'))
  await press(page, 'Add media')
  await focused(page).toBe('Open files')
  await expanded.toBe('true')
  await page.locator('.menu:popover-open').getByRole('button').last().focus()
  await page.keyboard.press('Tab')
  await expanded.toBe('false')
  expect(await page.locator('.menu:popover-open').count()).toBe(0)
}))

it('says of each film what its card shows, and how many a search has found', () => withPage(async page => {
  await chooseFolder(page, 'Shows', { 'A/Film.mp4': '/test-video.mp4', 'B/Film.mp4': '/test-video.mp4', 'Gone.mp4': '/test-video.mp4', 'Seen.mp4': '/test-video.mp4' })
  await click(page, 'Actions for Seen.mp4')
  await click(page, 'Mark as watched')
  await removeFiles(page, 'Shows', ['Gone.mp4'])
  await click(page, 'Refresh folder')
  await page.locator('#library-search').fill('mp4')
  await expect.poll(() => page.locator('.browser [role=status]').textContent()).toBe('4 results')
  const cdp = await page.context().newCDPSession(page)
  const about = async (name: string) => {
    const { root } = await cdp.send('DOM.getDocument')
    const { nodes } = await cdp.send('Accessibility.queryAXTree', { nodeId: root.nodeId, role: 'button', accessibleName: name })
    return nodes.map(({ description }) => String(description?.value)).sort()
  }
  await expect.poll(() => about('Play Film.mp4')).toEqual([expect.stringMatching(/^Shows \/ A · MP4 .*00:05/), expect.stringMatching(/^Shows \/ B · MP4 .*00:05/)])
  expect(await about('Play Seen.mp4')).toEqual([expect.stringContaining('Watched')])
  expect(await about('Play Gone.mp4')).toEqual([expect.stringContaining('Missing')])
  await click(page, 'Play Seen.mp4')
  await playing(page)
  await page.keyboard.press('Escape')
  expect(await page.locator('.browser [aria-current=true]').getAttribute('aria-label')).toBe('Play Seen.mp4')
}))

it('announces that a song cannot be played', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles({ name: 'Broken.mp3', mimeType: '', buffer: Buffer.from('nothing at all') })
  await expect.poll(() => page.locator('.stage [role=alert]').allTextContents()).toEqual(['Could not play this source. Try another file or link.'])
}))

it('has room for larger text in the queue, which Q opens with Caps Lock on too', () => withPage(async page => {
  await page.addStyleTag({ content: 'html { font-size: 20px !important }' })
  await chooseFolder(page, 'Shows', films(6))
  await click(page, 'Add all to queue')
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Q', code: 'KeyQ' })))
  const outside = await page.locator('.queued').evaluateAll(rows => rows.filter(row => {
    const { top, bottom } = row.getBoundingClientRect()
    const art = row.querySelector('.art')!.getBoundingClientRect()
    return art.top < top || art.bottom > bottom
  }).length)
  expect([await page.locator('.queued').count(), outside]).toEqual([6, 0])
}))

it('opens files for Ctrl+O, also on a keyboard without Latin letters', () => withPage(async page => {
  expect(await page.evaluate(() => ['o', 'щ', 'خ', 'p'].map(key => {
    let asked = false
    Object.assign(window, { showOpenFilePicker: () => {
      asked = true
      return Promise.reject(new DOMException('', 'AbortError'))
    } })
    window.dispatchEvent(new KeyboardEvent('keydown', { key, code: key === 'p' ? 'KeyP' : 'KeyO', ctrlKey: true }))
    return asked
  }))).toEqual([true, true, true, false])
}))

it('shows where a long folder name begins, also one written from the right', () => withPage(async page => {
  const folder = 'أفلام العائلة القديمة من البيت الكبير '.repeat(4).trim()
  const begins = (where: string) => page.locator(where).first().evaluate(element => {
    const range = document.createRange()
    range.setStart(element.firstChild!, 0)
    range.setEnd(element.firstChild!, 5)
    const [word, box] = [range, element].map(part => part.getBoundingClientRect())
    return element.scrollWidth > element.clientWidth && word.left >= box.left - 1 && word.right <= box.right + 1
  })
  await chooseFolder(page, folder, { 'One.mp4': '/test-video.mp4', 'Season/Two.mp4': '/test-video.mp4' })
  await click(page, 'Season')
  expect(await begins('.breadcrumbs button')).toBe(true)
  await click(page, 'Play Two.mp4')
  await playing(page)
  await wake(page)
  expect(await begins('.library-return span')).toBe(true)
  await click(page, 'Back to library')
  await click(page, 'Save as playlist')
  await page.locator('#playlist-name').fill('Weekend')
  await click(page, 'Create playlist', 'dialog')
  await click(page, 'Add from library')
  expect(await begins('dialog small')).toBe(true)
}))

it('closes a dialog for a press outside it, but not for one that began in it', () => withPage(async page => {
  await click(page, 'Open link', '.welcome')
  const { x, y } = (await page.locator('#media-url').boundingBox())!
  await page.mouse.move(x + 100, y + 10)
  await page.mouse.down()
  await page.mouse.move(x - 100, y + 10)
  await page.mouse.up()
  expect(await page.locator('dialog').count()).toBe(1)
  await page.mouse.click(x - 100, y + 10)
  await page.locator('dialog').waitFor({ state: 'detached' })
}))

it('keeps deep folder names and every playback action in view on a touch screen', () => withPage(async page => {
  await page.setViewportSize({ width: 360, height: 740 })
  await chooseFolder(page, 'Shows', { 'Series A/Season 1/Short.mp4': '/test-video.mp4' })
  await click(page, 'Series A')
  await click(page, 'Season 1')
  await page.getByRole('button', { name: 'Play Short.mp4' }).waitFor()
  const titleFits = await page.locator('.breadcrumbs h1').evaluate(node => {
    const title = node.getBoundingClientRect()
    return title.right <= node.parentElement!.getBoundingClientRect().right && node.scrollWidth <= node.clientWidth
  })
  const rows = await page.locator('.collection-actions > button').evaluateAll(
    buttons => new Set(buttons.filter(b => b.clientWidth).map(b => Math.round(b.getBoundingClientRect().y))).size,
  )
  await page.locator('input[type=file]').setInputFiles(['chapters.mkv', 'normalizer-aac.mp4', 'test-video.mp4'].map(fixture))
  await playing(page)
  await wake(page)
  await click(page, 'Next')
  await page.waitForFunction(() => document.querySelector('video')!.duration > 30)
  for (const width of [320, 360, 390, 480, 500, 768]) {
    await page.setViewportSize({ width, height: 740 })
    const actions = await page.locator('.control-bar .actions button').evaluateAll(buttons =>
      buttons.filter(b => b.clientWidth).map(b => ({ end: b.getBoundingClientRect().right, name: b.className })))
    expect(actions.some(action => action.name.includes('full-screen'))).toBe(true)
    expect(actions.filter(action => action.end > width), 'off-screen actions at ' + width).toEqual([])
  }
  expect(titleFits).toBe(true)
  expect(rows).toBe(1)
}, '', true))

it('fits a touch screen: whole pictures in the list view, whole notices, and no words for a mouse or a keyboard', () => withPage(async page => {
  await page.setViewportSize({ width: 402, height: 714 })
  await click(page, 'Show navigation')
  for (const words of ['.welcome p', '.search kbd', '[aria-label="Library shortcuts"]']) {
    expect(await page.locator(words).isVisible(), words).toBe(false)
  }
  await click(page, 'Close sidebar')
  await chooseFolder(page, 'Shows', films(1))
  await click(page, 'List view')
  const [picture, box] = await Promise.all(['.art', '.select-item'].map(part => page.locator('.media-item ' + part).boundingBox()))
  expect(box!.x + box!.width).toBeLessThanOrEqual(picture!.x)
  await page.route('**/gone.mp4', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await click(page, 'Add media')
  await click(page, 'Open link', '.menu')
  await page.fill('#media-url', new URL('/gone.mp4', page.url()).href)
  await click(page, 'Open', 'dialog')
  const notice = page.locator('.notifications').getByText('Could not open the link.')
  await notice.waitFor()
  expect(await notice.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0)
}, '', true))

it('closes the queue and the navigation over a phone\'s page with Back, and nothing else', () => withPage(async page => {
  await page.setViewportSize({ width: 360, height: 740 })
  await chooseFolder(page, 'Shows', films(2))
  await click(page, 'Play Film 1.mp4')
  await playing(page)
  await wake(page)
  await click(page, 'Show queue')
  const shown = () => page.evaluate(() => [
    !!document.querySelector('.queue'), !!document.querySelector('.sidebar[data-open=true]'), document.querySelector<HTMLElement>('.player-app')!.dataset.expanded,
  ])
  expect(await shown()).toEqual([true, false, 'true'])
  await page.goBack()
  await expect.poll(shown).toEqual([false, false, 'true'])
  await page.goBack()
  await expect.poll(shown).toEqual([false, false, 'false'])
  await click(page, 'Show navigation')
  await page.goBack()
  await expect.poll(shown).toEqual([false, false, 'false'])
  await heading(page, 'Shows')
  await page.goBack()
  await heading(page, 'Home')
}, '', true))

it('closes what is open in the library with Back on a phone, and then leaves the page', () => withPage(async page => {
  await page.evaluate(installPhoneBack)
  const back = async () => { if (!await page.evaluate(() => window.phoneBack())) await page.goBack() }
  const open = () => page.evaluate(() => [
    ...['.player-app[data-expanded=true]', '.queue', '.sidebar[data-open=true]', '.selection'].filter(part => document.querySelector(part)),
    document.querySelector<HTMLInputElement>('#library-search')!.value,
  ])
  await page.setViewportSize({ width: 360, height: 740 })
  await chooseFolder(page, 'Shows', films(2))
  await page.locator('#library-search').fill('Film')
  await click(page, 'Select Film 1.mp4')
  await click(page, 'Show queue', '.toolbar')
  await expect.poll(open).toEqual(['.queue', '.selection', 'Film'])
  await back()
  await expect.poll(open).toEqual(['.selection', 'Film'])
  await back()
  await expect.poll(open).toEqual(['Film'])
  await click(page, 'Play Film 1.mp4')
  await expect.poll(open).toEqual(['.player-app[data-expanded=true]', 'Film'])
  await back()
  await expect.poll(open).toEqual(['Film'])
  await back()
  await expect.poll(open).toEqual([''])
  await click(page, 'Show navigation')
  await back()
  await expect.poll(open).toEqual([''])
  // where the queue is a column
  await page.setViewportSize({ width: 914, height: 411 })
  await click(page, 'Show queue', '.toolbar')
  await back()
  await expect.poll(open).toEqual([''])
  await heading(page, 'Shows')
  await back()
  await heading(page, 'Home')
}, '', true))

it('closes one thing at a time with Escape on a tablet, where the browser takes the key for Back too', () => withPage(async page => {
  const open = () => page.evaluate(() => ['.queue', '.selection'].filter(part => document.querySelector(part)))
  await page.setViewportSize({ width: 1024, height: 700 })
  await chooseFolder(page, 'Shows', films(2))
  await click(page, 'Show queue', '.toolbar')
  await page.locator('#library-search').fill('Film')
  await page.keyboard.press('Escape')
  await expect.poll(() => page.locator('#library-search').inputValue()).toBe('')
  expect(await open()).toEqual(['.queue'])
  await click(page, 'Select Film 1.mp4')
  await page.keyboard.press('Escape')
  await expect.poll(open).toEqual(['.selection'])
}, '', true))

it('shows the number of an episode behind a long name on a phone, wherever the name stands', () => withPage(async page => {
  const name = '[Group] Long Walk to the Blue Mountains - 01 (1080p) [ABCD1234]'
  const number = (place: string) => page.locator(place + ' strong', { hasText: 'Long' }).evaluate(node => {
    const range = document.createRange()
    const at = node.textContent!.indexOf('01')
    range.setStart(node.firstChild!, at)
    range.setEnd(node.firstChild!, at + 2)
    const [inside, whole] = [range, node].map(part => part.getBoundingClientRect())
    return inside.right <= whole.right && inside.bottom <= whole.bottom
  })
  await page.setViewportSize({ width: 411, height: 840 })
  await chooseFolder(page, 'Shows', { [name + '.mp4']: '/test-video.mp4', 'Short.mp4': '/test-video.mp4' })
  for (const width of [411, 360]) {
    await page.setViewportSize({ width, height: 840 })
    await click(page, 'Grid view')
    expect(await number('.tiles'), 'on a card at ' + width).toBe(true)
    const [short, buttons] = await page.locator('.tiles .media-item', { hasText: 'Short' }).locator('strong, .item-actions button:not(.like) svg')
      .evaluateAll(parts => parts.map(part => part.getBoundingClientRect()).map(({ top, bottom }) => (top + bottom) / 2))
    expect(Math.abs(buttons - short), 'from a short name to its buttons at ' + width).toBeLessThan(10)
    await click(page, 'List view')
    expect(await number('.rows'), 'in the list at ' + width).toBe(true)
    await click(page, 'Play ' + name + '.mp4')
    expect(await number('.player-head'), 'over the film at ' + width).toBe(true)
    await page.goBack()
    await click(page, 'Show queue', '.toolbar')
    expect(await number('.queued'), 'in the queue at ' + width).toBe(true)
    await click(page, 'Close queue')
  }
}, '', true))

it('has the buttons of Open link above the keyboard of a phone', () => withPage(async page => {
  await page.setViewportSize({ width: 411, height: 840 })
  await click(page, 'Open link', '.welcome')
  for (const part of ['[type=checkbox]', '[type=submit]']) {
    const { y, height } = (await page.locator('dialog ' + part).boundingBox())!
    // what the keyboard of Chrome 149 on Android leaves
    expect(y + height, part).toBeLessThan(407)
  }
}, '', true))

it('has the film and its subtitle end above the line of a phone on its side, but for full screen', () => withPage(async page => {
  await page.setViewportSize({ width: 914, height: 411 })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 24 } })
  await page.locator('input[type=file]').setInputFiles(fixture('test-video.mkv'))
  await playing(page)
  const ends = () => page.locator('.media-player-stage > div > :is(.video, .subtitles)').evaluateAll(parts => parts.map(part => innerHeight - part.getBoundingClientRect().bottom))
  expect(await ends()).toEqual([24, 24])
  await wake(page)
  await click(page, 'Full screen')
  await expect.poll(ends).toEqual([0, 0])
}, '', true))

it('keeps clear of the notch of a phone on its side, and has text that no phone zooms in on', () => withPage(async page => {
  await page.setViewportSize({ width: 844, height: 390 })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: 47, right: 47 } })
  await chooseFolder(page, 'Shows', films(2))
  await click(page, 'List view')
  const hidden = (root: string) => page.locator(root).getByRole('button').evaluateAll(buttons => buttons.filter(button => {
    const { left, right, width } = button.getBoundingClientRect()
    return width && (left < 47 || right > innerWidth - 47)
  }).map(button => button.getAttribute('aria-label') ?? button.textContent))
  expect(await hidden('.library')).toEqual([])
  await click(page, 'Show navigation')
  expect(await hidden('.sidebar')).toEqual([])
  await click(page, 'Close sidebar')
  await click(page, 'Play Film 1.mp4')
  await playing(page)
  await page.keyboard.press('Escape')
  expect(await hidden('.stage')).toEqual([])
  await click(page, 'Show queue', '.toolbar')
  expect(await hidden('.queue')).toEqual([])
  await click(page, 'Close queue')

  const size = (selector: string) => page.locator(selector).first().evaluate(field => parseFloat(getComputedStyle(field).fontSize))
  expect(await size('#library-search')).toBeGreaterThanOrEqual(16)
  await click(page, 'Add media')
  await click(page, 'Open link', '.menu')
  expect(await size('#media-url')).toBeGreaterThanOrEqual(16)
}, '', true))

it('names the player\'s keys on a touch screen only once one is pressed', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles(fixture('test-video.mp4'))
  await playing(page)
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
  await wake(page)
  await page.locator('.control-bar button.settings').click()
  await page.locator('.popover').getByText('Playback speed').waitFor()
  expect(await page.locator('.popover').getByText('Keyboard shortcuts').isVisible()).toBe(false)
  await page.keyboard.press('?')
  await page.locator('.popover').getByText('Play or pause').waitFor()
}, '', true))

it('gives a saved moment buttons that a finger can hit', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles(fixture('test-video.mp4'))
  await playing(page)
  await wake(page)
  await page.locator('.control-bar button.settings').click()
  await page.locator('.popover > div').getByText('Chapters').click()
  await page.locator('.popover').getByText('Save this moment').click()
  for (const name of ['Rename', 'Remove']) {
    const { width, height } = (await page.locator('.popover').getByRole('button', { name, exact: true }).boundingBox())!
    expect(Math.min(width, height), name).toBeGreaterThanOrEqual(44)
  }
}, '', true))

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
const nearEnd = (page: Page) => page.evaluate(() => {
  const video = document.querySelector('video')!
  video.currentTime = video.duration - 0.25
})
const current = (page: Page) => page.title().then(title => title.replace(' - FKN Player', ''))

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
  await page.locator('input[type=file]').setInputFiles([join(folder, 'Season 1', 'Episode 10.mp4'), fixture('normalizer-aac.mp4'), fixture('test-video.mp4')])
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

it('stops a slow thumbnail worker from requesting new file bytes after navigation starts', () => withPage(async page => {
  const resume = Promise.withResolvers<void>()
  const decoder = /\/worker-[\w-]+\.js$/
  await page.route(decoder, async route => {
    await resume.promise
    await route.continue()
  })
  await page.evaluate(() => {
    const file = new File(['not a native video'], 'Partial.mkv')
    window.Worker = class extends Worker {
      override terminate() {
        document.body.dataset.terminated = 'yes'
        super.terminate()
      }
    }
    const slice = file.slice.bind(file)
    const handle = {
      kind: 'file', name: file.name, getFile: () => Promise.resolve(file),
      isSameEntry: () => false,
    }
    Object.assign(window, {
      showDirectoryPicker: async () => ({
        name: 'Gallery', kind: 'directory', values: () => [handle], getFileHandle: () => Promise.resolve(handle),
      }),
    })
    file.slice = (...args) => {
      document.body.dataset.requested = 'yes'
      return slice(...args)
    }
  })
  try {
    // Choosing a folder also fetches this file ahead of time. Only the worker's own request counts here.
    const byWorker = (request: Request) => decoder.test(request.url()) && request.resourceType() !== 'fetch'
    const requested = page.waitForRequest(byWorker)
    await click(page, 'Add folder', '.welcome')
    await requested
    const finished = page.waitForResponse(response => byWorker(response.request()))
    await page.evaluate(() => { window.dispatchEvent(new Event('beforeunload')) })
    resume.resolve()
    await finished
    await page.waitForFunction(() => !!document.body.dataset.requested || !!document.body.dataset.terminated)
    expect(await page.locator('body').getAttribute('data-requested')).toBeNull()
  } finally {
    resume.resolve()
  }
}))

it('reads the full size when a media host hides Content-Range from the app', () => withPage(async page => {
  const video = readFileSync(fixture('test-video.mp4'))
  const url = 'https://clips.example/short.mp4'
  let headRequests = 0
  let largestRead = 0
  await page.route(url, route => {
    const request = route.request()
    const headers = { 'access-control-allow-origin': '*', 'content-type': 'video/mp4' }
    if (request.method() === 'HEAD') {
      headRequests++
      return route.fulfill({ headers: { ...headers, 'content-length': String(video.length) } })
    }
    const span = /^bytes=(\d+)-(\d+)$/.exec(request.headers().range)
    if (!span) return route.fulfill({ status: 416, headers })
    const body = video.subarray(Number(span[1]), Number(span[2]) + 1)
    largestRead = Math.max(largestRead, body.length)
    return route.fulfill({
      status: 206, body, headers: { ...headers, 'content-range': 'bytes ' + span[1] + '-' + span[2] + '/' + video.length },
    })
  })
  await click(page, 'Open link', '.welcome')
  await page.fill('#media-url', url)
  await click(page, 'Open', 'dialog')
  await playing(page)
  expect(headRequests).toBe(1)
  expect(largestRead).toBeGreaterThan(2)
}))

it('keeps two open tabs in step, each with its own queue', () => withPage(async page => {
  const other = await page.context().newPage()
  await other.goto(page.url())
  await other.locator('.welcome').waitFor()
  await chooseFolder(page, 'Shared', { 'One.mp4': '/test-video.mp4', 'Two.mp4': '/test-video.mp4' })
  await click(page, 'Save as playlist')
  await page.locator('#playlist-name').fill('Weekend')
  await click(page, 'Create playlist', 'dialog')
  // The tab that was open first shows the playlist, reads the folder it never picked, and saves over the same file.
  await click(other, 'Weekend', 'nav')
  await click(other, 'Play Two.mp4')
  await playing(other)
  await other.evaluate(() => {
    const video = document.querySelector('video')!
    video.pause()
    video.currentTime = 3
  })
  await other.waitForFunction(() => !document.querySelector('video')!.seeking)
  await wake(other)
  await click(other, 'Close player')
  await click(page, 'Show queue')
  expect(await page.locator('.queued').count()).toBe(0)
  await page.reload()
  await click(page, 'Home', 'nav')
  await page.locator('.shelf').first().getByText('Two', { exact: true }).waitFor()
  expect(await page.locator('.nav-item').allTextContents()).toEqual(expect.arrayContaining(['Shared', 'Weekend']))
}))

it('lists files added since the last visit or while away, and opens subtitles kept in a Subs folder', () => withPage(async page => {
  await chooseFolder(page, 'Films', {
    'Film/Film.mp4': '/test-video.mp4', 'Film/Subs/2_English.srt': subtitle, 'Extras/Notes.txt': 'Notes',
  })
  await page.locator('.browser .collections').waitFor()
  expect(await page.locator('.browser .collections button').allTextContents()).toEqual(['Film'])
  await saved(page, 'Film.mp4')
  await writeFolder(page, 'Films', { 'Added.mp4': '/test-video.mp4' })
  await page.reload()
  await page.getByRole('button', { name: 'Play Added.mp4' }).waitFor()
  await writeFolder(page, 'Films', { 'Later.mp4': '/test-video.mp4' })
  await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')) })
  await page.getByRole('button', { name: 'Play Later.mp4' }).waitFor()
  await click(page, 'Film')
  await click(page, 'Play Film.mp4')
  await playing(page)
  await wake(page)
  await click(page, 'Subtitles', '.stage')
  await page.locator('.stage').getByText('2_English').waitFor()
}))

/** Pauses at 21 s and opens the page that lists the moments saved in what is playing. */
const openMoments = async (page: Page) => {
  await page.evaluate(() => {
    const video = document.querySelector('video')!
    video.pause()
    video.currentTime = 21
  })
  await page.waitForFunction(() => !document.querySelector('video')!.seeking)
  await wake(page)
  await page.locator('.control-bar button.settings').click()
  await click(page, 'Chapters', '.popover')
}
const moments = (page: Page) => expect.poll(() => page.locator('.popover .moment').allTextContents())

it('keeps the moments saved in a file through a new scan and a reload, and forgets them with the folder', () => withPage(async page => {
  await chooseFolder(page, 'Films', { 'Film.mp4': '/normalizer-aac.mp4' })
  await page.locator('.art img').evaluate(preview => Object.assign(preview, { decoded: 'once' }))
  await click(page, 'Play Film.mp4')
  await playing(page)
  await openMoments(page)
  await click(page, 'Save this moment', '.popover')
  await moments(page).toEqual(['Saved moment0:21'])
  await click(page, 'Rename', '.popover')
  await page.keyboard.type('Film / fog q')
  await page.keyboard.press('Enter')
  await moments(page).toEqual(['Film / fog q0:21'])
  expect(await page.evaluate(() => document.fullscreenElement)).toBeNull()
  await saved(page, '"bookmarks":[{"time":21,"title":"Film / fog q"}]')
  expect(await page.evaluate(() => 'decoded' in (document.querySelector('.art img') ?? {})), 'the preview was decoded again').toBe(true)

  await writeFolder(page, 'Films', { 'Added.mp4': '/test-video.mp4' })
  await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')) })
  await saved(page, 'Added.mp4')
  await saved(page, 'Film / fog q')
  await page.reload()
  await click(page, 'Films', 'nav')
  await click(page, 'Play Film.mp4')
  await playing(page)
  await openMoments(page)
  await moments(page).toEqual(['Film / fog q0:21'])

  await click(page, 'Close player')
  await click(page, 'Folder options')
  await click(page, 'Remove folder')
  await click(page, 'Remove', 'dialog')
  await stored(page, 'library').not.toContain('Film / fog q')
}))

it('offers to remove a loose file and one that is gone from its folder, but no file that the folder would bring back', () => withPage(async page => {
  await chooseFolder(page, 'Films', { 'Gone.mp4': '/test-video.mp4', 'Here.mp4': '/test-video.mp4' })
  await page.locator('input[type=file]').setInputFiles(fixture('normalizer-aac.mp4'))
  await playing(page)
  await wake(page)
  await click(page, 'Close player')
  await removeFiles(page, 'Films', ['Gone.mp4'])
  await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')) })
  await saved(page, '"missing":true')
  await page.fill('#library-search', 'mp4')
  const offered: string[] = []
  for (const name of ['Gone.mp4', 'normalizer-aac.mp4', 'Here.mp4']) {
    await click(page, 'Actions for ' + name)
    if (await page.locator('.menu:popover-open').getByText('Remove from library').isVisible()) offered.push(name)
    await page.keyboard.press('Escape')
    await page.locator('.media-item').getByRole('button', { name: 'Select ' + name }).click()
    if (await page.getByRole('button', { name: 'Remove selection from library' }).isVisible()) offered.push('selected with ' + name)
  }
  expect(offered).toEqual(['Gone.mp4', 'selected with Gone.mp4', 'normalizer-aac.mp4', 'selected with normalizer-aac.mp4'])
  expect(await page.locator('.unavailable').allTextContents()).toEqual(['Missing'])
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

it('keeps the moments saved in a temporary link for this visit alone', () => withPage(async page => {
  await playing(page)
  await openMoments(page)
  await click(page, 'Save this moment', '.popover')
  await moments(page).toEqual(['Saved moment0:21'])
  await click(page, 'Close player')
  await click(page, 'Videos', 'nav')
  await click(page, 'Play normalizer-aac.mp4')
  await playing(page)
  await openMoments(page)
  await moments(page).toEqual(['Saved moment0:21'])
  await click(page, 'Close player')
  await click(page, 'New playlist', 'nav')
  await page.locator('#playlist-name').fill('Saved after it')
  await click(page, 'Create playlist', 'dialog')
  await saved(page, 'Saved after it')
  await stored(page, 'library').not.toContain('bookmarks')
}, '?src=/normalizer-aac.mp4?temporary=yes'))

it('goes on from a saved place also once no new ones are saved', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles(fixture('normalizer-aac.mp4'))
  await playing(page)
  await page.evaluate(() => { document.querySelector('video')!.currentTime = 30 })
  await stored(page, 'history').toMatch(/"time":3\d/)
  await wake(page)
  await click(page, 'Close player')
  await click(page, 'Settings', 'nav')
  await page.getByRole('switch', { name: 'Remember playback progress' }).uncheck()
  await page.keyboard.press('Escape')
  await click(page, 'Videos', 'nav')
  await click(page, 'Play normalizer-aac.mp4', '.browser')
  await playing(page)
  expect(await page.evaluate(() => document.querySelector('video')!.currentTime)).toBeGreaterThan(29)
}))

it('carries on with the same show from Continue playing, and offers its next episode', () => withPage(async page => {
  await chooseFolder(page, 'Shows', {
    'Alpha/Alpha 1.mp4': '/test-video.mp4', 'Alpha/Alpha 2.mp4': '/test-video.mp4',
    'Beta/Beta 1.mp4': '/test-video.mp4', 'Beta/Beta 2.mp4': '/test-video.mp4',
  })
  await click(page, 'Beta')
  await click(page, 'Play Beta 1.mp4')
  await playing(page)
  await page.evaluate(() => {
    const video = document.querySelector('video')!
    video.pause()
    video.currentTime = 3
  })
  await page.waitForFunction(() => !document.querySelector('video')!.seeking)
  await wake(page)
  await click(page, 'Close player')
  await click(page, 'Shows', 'nav')
  await click(page, 'Alpha')
  await click(page, 'Actions for Alpha 1.mp4')
  await click(page, 'Mark as watched')
  await click(page, 'Home', 'nav')
  expect(await titles(page, '.shelf:first-of-type')).toEqual(['Alpha 2', 'Beta 1'])
  expect(await page.locator('.shelf').first().locator('small').first().textContent()).toContain('Up next')
  await click(page, 'Play Beta 1.mp4', '.shelf:first-of-type')
  await playing(page)
  await wake(page)
  await click(page, 'Show queue')
  expect(await titles(page, '.queue')).toEqual(['Beta 1', 'Beta 2'])
}))

it('takes a video left in its credits for watched, and goes on with the next one where that was left', () => withPage(async page => {
  const leaveAt = async (time: number) => {
    await playing(page)
    await page.evaluate(time => {
      const video = document.querySelector('video')!
      video.pause()
      video.currentTime = time
    }, time)
    await page.waitForFunction(time => {
      const video = document.querySelector('video')!
      return !video.seeking && video.currentTime >= time
    }, time)
    await wake(page)
    await click(page, 'Close player')
    await click(page, 'Home', 'nav')
  }
  await chooseFolder(page, 'Shows', { 'Show 1.mp4': '/normalizer-aac.mp4', 'Show 2.mp4': '/normalizer-aac.mp4' })
  await click(page, 'Play Show 1.mp4')
  await leaveAt(50)
  expect(await titles(page, '.shelf:first-of-type')).toEqual(['Show 1'])
  await click(page, 'Play Show 1.mp4', '.shelf:first-of-type')
  await leaveAt(55)
  expect(await titles(page, '.shelf:first-of-type')).toEqual(['Show 2'])
  await click(page, 'Play Show 2.mp4', '.shelf:first-of-type')
  await leaveAt(30)

  await click(page, 'Shows', 'nav')
  await click(page, 'Play Show 1.mp4')
  await playing(page)
  expect(await page.evaluate(() => document.querySelector('video')!.currentTime)).toBeLessThan(30)
  await nearEnd(page)
  await expect.poll(() => current(page)).toBe('Show 2')
  await page.waitForFunction(() => {
    const { currentTime } = document.querySelector('video')!
    return currentTime >= 30 && currentTime < 50
  }, undefined, { timeout: 10_000 })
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

it('names the tab, answers the media keys and comes back at the same volume', () => withPage(async page => {
  await page.addInitScript(() => {
    const set = MediaSession.prototype.setActionHandler
    MediaSession.prototype.setActionHandler = function (action, handler) {
      Object.assign(window, { [action]: handler })
      set.call(this, action, handler)
    }
  })
  await page.reload()
  const open = (...names: string[]) => page.locator('input[type=file]').setInputFiles(names.map(fixture))
  const volume = () => page.evaluate(() => document.querySelector('video')!.volume)
  await open('normalizer-aac.mp4', 'test-video.mp4')
  await playing(page)
  expect(await page.title()).toBe('normalizer-aac - FKN Player')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  const chosen = await volume()
  expect(chosen).toBeLessThan(1)
  const press = (key: string) => page.evaluate(key => { (window as unknown as Record<string, () => void>)[key]() }, key)
  await page.waitForFunction(() => document.querySelector('video')!.currentTime > 1)
  await press('previoustrack')
  await page.waitForFunction(() => document.querySelector('video')!.currentTime < 1)
  await playing(page)
  expect(await page.title()).toBe('normalizer-aac - FKN Player')
  await press('nexttrack')
  await page.waitForFunction(() => document.title === 'test-video - FKN Player')
  expect(await page.evaluate(() => [navigator.mediaSession.metadata?.title, Reflect.get(window, 'nexttrack')])).toEqual(['test-video', null])
  await playing(page)
  expect(await volume()).toBe(chosen)
  await page.reload()
  expect(await page.title()).toBe('FKN Player')
  await open('test-video.mp4')
  await playing(page)
  expect(await volume()).toBe(chosen)
}))

it('offers no sound settings where the browser gives no sound to work on', () => withPage(async page => {
  // as Safari
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'vendor', { value: 'Apple Computer, Inc.' }))
  await page.reload()
  await click(page, 'Settings', 'nav')
  const settings = page.locator('dialog section').first()
  await settings.getByText('Ambient mode').waitFor()
  for (const label of ['Normalize volume', 'Sound']) expect(await settings.getByText(label, { exact: true }).count(), label).toBe(0)
}))

it('shows the same settings in its own panel and in the player, and keeps them when the library is cleared', () => withPage(async page => {
  await click(page, 'Settings', 'nav')
  const panel = page.locator('dialog')
  await panel.getByRole('switch', { name: 'Normalize volume' }).uncheck()
  const sound = panel.getByRole('combobox', { name: 'Sound', exact: true })
  expect(await sound.locator('option').allTextContents()).toEqual(['Original', 'Clearer voices', 'Less bass', 'Softer highs'])
  await sound.selectOption('Less bass')
  expect(await sound.inputValue()).toBe('lessBass')
  await panel.getByRole('button', { name: 'Text size up' }).click()
  await panel.getByLabel('Subtitle language').selectOption('French')
  await panel.getByLabel('Audio language').selectOption('Japanese')
  const chosen = { soundPreset: 'lessBass', subtitleSize: 1.1, subtitleLanguage: 'fr', audioLanguage: 'ja' }
  expect(await kept(page)).toEqual({ normalizeVolume: false, ...chosen })
  await click(page, 'Storage and privacy', 'dialog')
  await click(page, 'Clear library', 'dialog')
  await click(page, 'Clear library', 'dialog')
  await page.reload()

  await page.locator('input[type=file]').setInputFiles([fixture('languages.mkv')])
  await playing(page)
  await wake(page)
  await page.locator('.control-bar button.settings').click()
  const row = page.locator('.popover').getByRole('switch', { name: 'Normalize volume' })
  expect(await row.getAttribute('aria-checked')).toBe('false')
  await row.click()
  await page.locator('.popover').getByRole('switch', { name: 'Ambient mode' }).click()
  expect(await kept(page)).toEqual({ normalizeVolume: true, ambientMode: false, ...chosen })
  await page.locator('.popover').getByRole('button', { name: 'Sound Less bass' }).click()
  await page.locator('.popover').getByRole('button', { name: 'Original' }).click()
  expect(await kept(page)).toEqual({ normalizeVolume: true, ambientMode: false, ...chosen, soundPreset: null })
}))

const openSubtitles = async (page: Page, name: string) => {
  await wake(page)
  await page.locator('.control-bar button.subtitles').click()
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), click(page, 'Open subtitles', '.popover')])
  await picker.setFiles([{ name, mimeType: 'application/x-subrip', buffer: Buffer.from(subtitle) }])
}

it('offers for a film that Safari has to turn what others have, and starts the next one as new', () => withPage(async page => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' })
    Object.defineProperty(window, 'showOpenFilePicker', { value: undefined })
  })
  await page.reload()
  const buffer = readFileSync(fixture('picture-turned.mp4'))
  await page.locator('input[type=file]').setInputFiles(['One', 'Two'].map(name => ({ name: name + '.mp4', mimeType: 'video/mp4', buffer })))
  await playing(page)
  // as the browser's own menu does
  await page.evaluate(() => { Object.assign(document.querySelector('video')!, { loop: true, controls: true }) })
  await openSubtitles(page, 'Holiday.srt')
  await page.locator('.stage').getByText('Hello there').waitFor()
  await wake(page)
  await page.getByRole('button', { name: 'Picture in picture', exact: true }).waitFor()
  await click(page, 'Next', '.stage')
  await page.waitForFunction(() => document.title.startsWith('Two'))
  await playing(page)
  expect(await page.evaluate(() => {
    const { loop, controls } = document.querySelector('video')!
    return { loop, controls }
  })).toEqual({ loop: false, controls: false })
}))

it('takes a subtitle file the viewer opens for their choice of language, but not its name', () => withPage(async page => {
  await page.addInitScript(() => Object.defineProperty(window, 'showOpenFilePicker', { value: undefined }))
  await page.reload()
  await page.locator('input[type=file]').setInputFiles([fixture('test-video.mp4')])
  await playing(page)
  await openSubtitles(page, 'Holiday 2018.srt')
  await expect.poll(() => kept(page)).toEqual({ subtitleLanguage: '' })
  await openSubtitles(page, 'Holiday.fr.srt')
  await expect.poll(() => kept(page)).toEqual({ subtitleLanguage: 'fr' })
  await page.locator('.subtitle-cue-line, canvas').first().waitFor()
  await openSubtitles(page, 'Holiday 2019.srt')
  await expect.poll(() => page.locator('.notifications').innerText()).toBe('')
  expect(await kept(page)).toEqual({ subtitleLanguage: 'fr' })
}))

it('shows and keeps the settings of the FKN account, asked for by the settings and by later visits', () => withPage(async page => {
  const fkn = page.context()
  let asked = 0
  await fkn.route('https://fkn.app/api', route => {
    asked++
    return route.fulfill({ path: join(import.meta.dirname, '../fkn-account.html') })
  })
  await fkn.route('https://fkn.app/osra/**', route => route.fulfill({ path: join(import.meta.dirname, '../../node_modules/osra/build/index.js') }))
  await page.reload()
  await page.locator('.player-app').waitFor()
  // well past the moment a later visit asks at
  await page.waitForTimeout(2500)
  expect(asked).toBe(0)
  await click(page, 'Settings', 'nav')
  const panel = page.locator('dialog')
  await panel.getByText('Synced', { exact: true }).waitFor()
  expect(await panel.getByRole('group', { name: 'Text size' }).locator('output').textContent()).toBe('150%')
  await panel.getByRole('switch', { name: 'Normalize volume' }).uncheck()
  const account = page.frames().find(frame => frame.url() === 'https://fkn.app/api')!
  await expect.poll(() => account.evaluate(() => JSON.parse(Reflect.get(window, 'file'))))
    .toEqual({ file: 'theirs', values: { subtitleSize: 1.5, normalizeVolume: false } })
  await page.reload()
  await expect.poll(() => asked).toBe(2)
}))

it('keeps its controls on screen when FKN docks its bar above the page', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles([fixture('test-video.mkv')])
  await playing(page)
  // what `@fkn/lib` does to the page for that
  await page.evaluate(() => {
    const { style } = document.documentElement
    style.setProperty('margin-top', '40px', 'important')
    style.setProperty('--fkn-inset-top', '40px')
  })
  expect(await page.evaluate(() => document.querySelector('.control-bar')!.getBoundingClientRect().bottom - innerHeight)).toBe(0)
}))

it('takes over once the settings an earlier version kept with the library', () => withPage(async page => {
  const former = { media: [], folders: [], playlists: [], queue: [], favorites: [], grid: false, keepHistory: true, sort: 'added',
    autoplayNext: true, ambient: false, normalize: true, volume: 0.25, subtitleLanguage: null }
  const write = (library: object) => page.evaluate(async text => {
    const file = await (await navigator.storage.getDirectory()).getFileHandle('library-v1.json', { create: true })
    const writer = await file.createWritable()
    await writer.write(text)
    await writer.close()
  }, JSON.stringify(library))
  await write(former)
  await page.reload()
  await page.locator('.player-app').waitFor()
  expect(await kept(page)).toEqual({ ambientMode: false, volume: 0.25, subtitleLanguage: null })
  await stored(page, 'library').toBe(JSON.stringify(
    { media: [], folders: [], playlists: [], queue: [], favorites: [], grid: false, keepHistory: true, sort: 'added' }))
  await click(page, 'Settings', 'nav')
  await page.locator('dialog').getByRole('switch', { name: 'Ambient mode' }).check()
  await page.reload()
  await page.locator('.player-app').waitFor()
  expect(await kept(page)).toEqual({ ambientMode: true, volume: 0.25, subtitleLanguage: null })

  // A tab still open on that version saves its whole library again, settings and all.
  await write(former)
  await page.reload()
  await page.locator('.player-app').waitFor()
  await stored(page, 'library').not.toContain('ambient')
  expect(await kept(page)).toEqual({ ambientMode: true, volume: 0.25, subtitleLanguage: null })
}))

it('goes back through the player and the pages with the browser, and keeps the page on reload', () => withPage(async page => {
  const expanded = (state: boolean) => page.locator('.player-app[data-expanded=' + state + ']').waitFor()
  await chooseFolder(page, 'Shows', { 'Alpha/Alpha 1.mp4': '/test-video.mp4' })
  await click(page, 'Alpha')
  await click(page, 'Play Alpha 1.mp4')
  await playing(page)
  await page.goBack()
  await expanded(false)
  await heading(page, 'Alpha')
  await page.goForward()
  await expanded(true)
  await wake(page)
  await click(page, 'Back to library')
  await expanded(false)
  // Leaving the player kept a second entry for this page. One press still moves on.
  await page.goBack()
  await heading(page, 'Shows')
  await saved(page, 'Alpha 1.mp4')
  await page.reload()
  await heading(page, 'Shows')
  await page.goBack()
  await heading(page, 'Home')
  await page.goForward()
  await heading(page, 'Shows')
  await click(page, 'Go back')
  await heading(page, 'Home')
  expect(await page.getByRole('button', { name: 'Go back' }).isDisabled()).toBe(true)
  await page.goBack()
  expect(page.url()).toBe('about:blank')
}))

it('returns to where a long folder was left, and shows a folder added while the player is open', () => withPage(async page => {
  const scrolled = () => page.locator('.browser').evaluate(node => node.scrollTop)
  await chooseFolder(page, 'Shows', Object.fromEntries(Array.from({ length: 60 }, (_, index) => ['Show ' + (index + 1) + '/1.mp4', '/test-video.mp4'])))
  await page.getByRole('button', { name: 'Show 55', exact: true }).scrollIntoViewIfNeeded()
  const left = await scrolled()
  expect(left).toBeGreaterThan(100)
  await click(page, 'Show 55')
  await heading(page, 'Show 55')
  expect(await scrolled()).toBe(0)
  await page.goBack()
  await heading(page, 'Shows')
  expect(await scrolled()).toBe(left)
  await click(page, 'Show 55')
  await click(page, 'Play 1.mp4')
  await playing(page)
  await writeFolder(page, 'More', { 'Other.mp4': '/test-video.mp4' })
  await page.evaluate(async () => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('More')
    Object.assign(window, { showDirectoryPicker: () => Promise.resolve(root) })
  })
  await page.keyboard.press('ControlOrMeta+Shift+O')
  await heading(page, 'More')
  await page.locator('.player-app[data-expanded=false] .mini').waitFor()
}))

it('selects a range with Shift, plays it in the order shown, and moves by row and column with the arrow keys', () => withPage(async page => {
  await chooseFolder(page, 'Season', Object.fromEntries(Array.from({ length: 7 }, (_, index) => [index + 1 + '.mp4', '/test-video.mp4'])))
  const links = page.locator('.browser .media-link')
  await links.nth(4).click({ modifiers: ['Shift'] })
  await links.nth(2).click({ modifiers: ['Shift'] })
  expect(await page.locator('.selection strong').innerText()).toBe('3 selected')
  await click(page, 'Cancel selection')
  const columns = await links.evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().top === nodes[0].getBoundingClientRect().top).length)
  const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).title)
  await page.keyboard.press('/')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowRight')
  expect(await focused()).toBe('2.mp4')
  await page.keyboard.press('ArrowDown')
  expect(await focused()).toBe(2 + columns + '.mp4')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  expect(await focused()).toBe('1.mp4')
  await links.nth(4).click({ modifiers: ['Shift'] })
  await links.nth(2).click({ modifiers: ['Shift'] })
  await click(page, 'Play selection')
  await playing(page)
  await wake(page)
  await click(page, 'Show queue')
  expect(await titles(page, '.queue')).toEqual(['3', '4', '5'])
}))

it('drops what was selected in a search along with the search', () => withPage(async page => {
  await chooseFolder(page, 'Films', { 'A/Apple.mp4': '/test-video.mp4', 'B/Berry.mp4': '/test-video.mp4' })
  await click(page, 'A')
  await click(page, 'Select Apple.mp4')
  const search = page.locator('#library-search')
  await search.press('Escape')
  expect(await page.locator('.selection strong').innerText()).toBe('1 selected')
  await search.fill('berry')
  await click(page, 'Select Berry.mp4')
  await search.press('Escape')
  await page.getByRole('button', { name: 'Play Apple.mp4' }).waitFor()
  expect(await page.locator('.selection').count()).toBe(0)
}))

it('drops what was selected once it has left the page', () => withPage(async page => {
  await chooseFolder(page, 'Films', { 'A.mp4': '/test-video.mp4', 'B.mp4': '/test-video.mp4' })
  await click(page, 'List view')
  const names = ['A.mp4', 'B.mp4']
  for (const name of names) await click(page, 'Favorite ' + name)
  await click(page, 'Favorites', 'nav')
  for (const name of names) await click(page, 'Select ' + name)
  await click(page, 'Unfavorite A.mp4')
  await expect.poll(() => page.locator('.selection strong').innerText()).toBe('1 selected')
  await click(page, 'Unfavorite B.mp4')
  await page.getByText('No favorites yet').waitFor()
  expect(await page.locator('.selection').count()).toBe(0)
}))

it('finds music by artist from any page', () => withPage(async page => {
  await chooseFolder(page, 'Music', {
    'Track 1.wav': wave({ IART: 'Nadia Wells', INAM: 'Harbor' }), 'Track 2.wav': wave({ IART: 'Oslo Trio', INAM: 'Night' }),
  })
  await click(page, 'Home', 'nav')
  await page.fill('#library-search', 'nadia')
  await page.locator('.browser').getByText('Harbor').waitFor()
  expect(await titles(page)).toEqual(['Harbor'])
}))

it('takes names for the same however their accents are stored', () => withPage(async page => {
  const [one, two] = ['NFC', 'NFD'].map(form => 'Amélie'.normalize(form))
  await chooseFolder(page, two, { [two + '.mp4']: '/test-video.mp4', 'Other.mp4': '/test-video.mp4' })
  await heading(page, two)
  for (const typed of [two, one, 'amelie']) {
    await page.fill('#library-search', '')
    await expect.poll(() => titles(page)).toHaveLength(2)
    await page.fill('#library-search', typed + '.mp4')
    await expect.poll(() => titles(page)).toEqual([two])
  }
  await click(page, 'New playlist', 'nav')
  await page.locator('#playlist-name').fill('Best of ' + two)
  await page.locator('summary').click()
  await page.getByLabel('Find media').fill('amelie.mp4')
  await page.getByRole('checkbox').check()
  await click(page, 'Create playlist', 'dialog')
  await click(page, 'Create playlist', 'nav')
  await page.locator('#playlist-name').fill('Best of ' + one)
  await page.getByText('This name is taken.').waitFor()
  await click(page, 'Cancel', 'dialog')
  await page.locator('input[type=file]').setInputFiles({ name: 'Best of ' + one + '.m3u', mimeType: 'audio/x-mpegurl', buffer: Buffer.from(one + '.mp4') })
  await heading(page, 'Best of ' + one + ' (2)')
  expect(await titles(page)).toEqual([two])
}))

it('reconnects a folder and a file whose accents have come to be stored another way', () => withPage(async page => {
  const [one, two] = ['NFC', 'NFD'].map(form => 'Amélie'.normalize(form))
  await chooseFolder(page, two, { 'Before.mp4': '/test-video.mp4' })
  await heading(page, two)
  await writeFolder(page, one, { 'After.mp4': '/test-video.mp4' })
  await page.evaluate(async name => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(name)
    Object.assign(window, { showDirectoryPicker: () => Promise.resolve(root) })
  }, one)
  await click(page, 'Folder options')
  await click(page, 'Reconnect folder')
  await page.getByRole('button', { name: 'Play After.mp4' }).waitFor()

  await page.addInitScript(() => Object.defineProperty(window, 'showOpenFilePicker', { value: undefined }))
  const film = (name: string) => ({ name: name + '.mp4', mimeType: 'video/mp4', buffer: readFileSync(fixture('test-video.mp4')) })
  await page.locator('input[type=file]').setInputFiles(film(two))
  await playing(page)
  await saved(page, two + '.mp4')
  await page.reload()
  await click(page, 'Videos', 'nav')
  await click(page, 'Play ' + two + '.mp4')
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), click(page, 'Choose file', 'dialog')])
  await picker.setFiles(film(one))
  await playing(page)
}))

it('goes on from a folder chosen again, however its accents are stored now', () => withPage(async page => {
  const [one, two] = ['NFC', 'NFD'].map(form => 'Amélie'.normalize(form))
  const films = (name: string) => ({ [name + ' 1.mp4']: '/test-video.mp4', [name + ' 2.mp4']: '/test-video.mp4' })
  await chooseFolder(page, two, films(two))
  await heading(page, two)
  await writeFolder(page, one, films(one))
  await page.evaluate(async ([from, to]) => {
    const root = await navigator.storage.getDirectory()
    await root.removeEntry(from, { recursive: true })
    const folder = await root.getDirectoryHandle(to)
    Object.assign(window, { showDirectoryPicker: () => Promise.resolve(folder) })
  }, [two, one])
  await click(page, 'Play ' + two + ' 1.mp4')
  await click(page, 'Choose folder', 'dialog')
  await playing(page)
  await wake(page)
  await click(page, 'Next', '.stage')
  await expect.poll(() => current(page)).toBe(one + ' 2')
}))

it('fetches the decoder while a file is still being chosen', () => withPage(async page => {
  await page.addInitScript(() => Object.defineProperty(window, 'showOpenFilePicker', { value: undefined }))
  await page.reload()
  const decoder = page.waitForResponse(response => /libav[\w-]*\.wasm/.test(response.url()))
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), click(page, 'Open files', '.welcome')])
  expect((await decoder).ok()).toBe(true)
  await picker.setFiles(fixture('test-video.mkv'))
  await playing(page)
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
