/// <reference types="node" />
import type { Page, Request } from 'playwright'

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, it } from 'vite-plus/test'

import {
  chooseFolder, click, current, films, fixture, heading, likeSafari, nearEnd, pickFolder, playing, removeFiles,
  saved, stored, subtitle, titles, wake, wave, withPage, work, writeFolder,
} from './app.fixture'

const folder = join(work, 'Shows')
beforeAll(() => {
  const season = join(folder, 'Season 1')
  mkdirSync(season, { recursive: true })
  copyFileSync(fixture('normalizer-aac.mp4'), join(season, 'Episode 2.mp4'))
  copyFileSync(fixture('test-video.mp4'), join(season, 'Episode 10.mp4'))
  writeFileSync(join(season, 'Episode 2.en.srt'), subtitle)
  writeFileSync(join(season, 'Notes.txt'), 'Notes')
})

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
  await pickFolder(page, 'Add folder', '.welcome', folder)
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
  await pickFolder(page, 'Choose folder', 'dialog', folder)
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

it('opens a folder dropped on a browser that has no handle for it, and a file dropped with it', () => withPage(async page => {
  // as Firefox and Safari
  await page.evaluate(() => { Reflect.deleteProperty(DataTransferItem.prototype, 'getAsFileSystemHandle') })
  const client = await page.context().newCDPSession(page)
  const drop = async (...files: string[]) => {
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await client.send('Input.dispatchDragEvent', { type, x: 700, y: 400, data: { items: [], files, dragOperationsMask: 1 } })
    }
  }
  await drop(folder)
  await click(page, 'Season 1')
  await expect.poll(() => titles(page)).toEqual(['Episode 2', 'Episode 10'])
  await click(page, 'Play Episode 10.mp4')
  await playing(page)
  await drop(folder, fixture('normalizer-aac.mp4'))
  await expect.poll(() => current(page), { timeout: 8000 }).toBe('normalizer-aac')
  await playing(page)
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
  await heading(page, 'Phone playlist')
  await click(page, 'Playlist options')
  await click(page, 'Rename playlist')
  await page.locator('#playlist-name').fill('Another playlist with a much longer name')
  await click(page, 'Save', 'dialog')
  await heading(page, 'Another playlist with a much longer name')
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
  await heading(page, 'Local picks')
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
        name: 'Gallery', kind: 'directory', entries: () => [[handle.name, handle]], getFileHandle: () => Promise.resolve(handle),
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

it('says that a film failed whose decoder could not be loaded, and plays it when it is pressed again', () => withPage(async page => {
  const decoder = /\/worker-[\w-]+\.js$/
  await page.route(decoder, route => route.fulfill({ status: 404 }))
  await chooseFolder(page, 'Films', { 'Film.mp4': '/test-video.mp4' })
  await click(page, 'Play Film.mp4')
  const alerts = expect.poll(() => page.locator('.stage [role=alert]').allTextContents())
  await alerts.toEqual(['Playback failed'])
  await page.unroute(decoder)
  await wake(page)
  await click(page, 'Back to library')
  await click(page, 'Play Film.mp4')
  await playing(page)
  await alerts.toEqual([])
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

it('reconnects a folder and a file whose accents have come to be stored another way, and a file that has grown since', () => withPage(async page => {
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
  const film = (name: string, more = '') => ({ name: name + '.mp4', mimeType: 'video/mp4', buffer: Buffer.concat([readFileSync(fixture('test-video.mp4')), Buffer.from(more)]) })
  await page.locator('input[type=file]').setInputFiles(film(two))
  await playing(page)
  await saved(page, two + '.mp4')
  await page.reload()
  await click(page, 'Videos', 'nav')
  await click(page, 'Play ' + two + '.mp4')
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), click(page, 'Choose file', 'dialog')])
  await picker.setFiles(film(one, '\0\0\0\bfree'))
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
