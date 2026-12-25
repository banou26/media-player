/// <reference types="node" />
import type { ServerResponse } from 'node:http'
import type { Page } from 'playwright'
import type { Handler } from './links.fixture'

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vite-plus/test'

import { click, fixture, playing, root, titles, wake, withPage } from './app.fixture'
import { alerts, contents, cors, file, give, handlers, host, list, lost, openLink, reaches, refused, time } from './links.fixture'

/** Which kind of player has the film: the browser's own plays the link itself. */
const isOurs = (page: Page) => page.evaluate(() => document.querySelector('.stage video')!.getAttribute('src')!.startsWith('blob:'))

it('opens what a link leads to when its name does not tell', () => withPage(async page => {
  handlers.listen = (request, response) => file(request, response, 'song.wav')
  handlers.watch = (request, response, name) => file(request, response, 'stream/' + (name || 'index.m3u8'))
  handlers.channels = (_, response) => {
    response.writeHead(200, { ...cors, 'content-type': 'audio/x-mpegurl' })
      .end(list(['#EXTINF:-1,First', host + '/file/test-video.mp4', '#EXTINF:-1,Second', host + '/file/song.wav']))
  }
  await openLink(page, '/listen?id=1')
  await playing(page)
  expect(await page.locator('.stage audio').count()).toBe(1)
  await openLink(page, '/watch/?id=2')
  await expect.poll(() => page.locator('.stage video').count()).toBe(1)
  await reaches(page, 1)
  for (const path of ['/channels/all.m3u8', '/channels/get.php?type=m3u_plus']) {
    await openLink(page, path)
    await expect.poll(() => titles(page)).toEqual(['First', 'Second'])
    await click(page, 'Links', 'nav')
  }
  // the list itself is no link of its own
  expect(await titles(page)).not.toContain('all')
  handlers.expired = (_, response) => { response.writeHead(200, { ...cors, 'content-type': 'text/html' }).end('<!doctype html>\n<p>Sign in\n') }
  await openLink(page, '/expired/more.m3u8')
  await page.locator('.notifications').getByText('Could not open the link.').waitFor()
  expect(await page.locator('nav').getByText('more').count()).toBe(0)
}))

it('leaves a film that a phone took upright to Safari\'s own player, which alone turns it in full screen too, and one in ProRes', () => withPage(async page => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' })
    const { canPlayType } = HTMLMediaElement.prototype
    HTMLMediaElement.prototype.canPlayType = function (type) { return type.includes('apch') ? 'probably' : canPlayType.call(this, type) }
  })
  await page.reload()
  const film = contents('picture-turned.mp4')
  /** The size of what is played as it is, and nothing of a film that comes in pieces. */
  const whole = () => page.evaluate(async () => (await (await fetch(document.querySelector('video')!.src)).blob()).size).catch(() => undefined)
  await page.locator('input[type=file]').setInputFiles([
    { name: 'Upright.mp4', mimeType: 'video/mp4', buffer: film },
    { name: 'Upright.srt', mimeType: 'text/plain', buffer: Buffer.from('1\n00:00:00,000 --> 00:00:04,000\nHello there\n') },
  ])
  await playing(page)
  expect(await whole()).toBe(film.length)
  await wake(page)
  await click(page, 'Subtitles', '.stage')
  await page.locator('.stage .popover').getByText('Upright').click()
  await page.locator('.stage .subtitle-cues').getByText('Hello there').waitFor()

  for (const [name, size] of [['picture-turned.mp4', film.length], ['test-video.mp4', undefined]] as const) {
    await openLink(page, '/file/' + name)
    await expect.poll(() => page.title()).toContain(name.split('.')[0])
    await playing(page)
    expect(await whole(), name).toBe(size)
  }

  // the player is told of ProRes, and the browser gets a film that it knows
  const other = Buffer.from(contents('test-video.mp4').toString('latin1').replaceAll('avc1', 'apch'), 'latin1')
  handlers.prores = (request, response) =>
    give(request, response, request.headers['sec-fetch-dest'] === 'video' ? contents('test-video.mp4') : other, cors)
  await openLink(page, '/prores/camera.mov')
  await expect.poll(() => page.title()).toContain('camera')
  await playing(page)
  expect(await isOurs(page)).toBe(false)
}))

it('plays a song that was saved as a film, and shows a mov that only the browser can decode', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles(fixture('song.webm'))
  await playing(page)
  expect(await page.locator('.stage audio').count()).toBe(1)

  // Safari can know a picture that the player's own decoder does not find
  handlers.known = (request, response) =>
    file(request, response, request.headers['sec-fetch-dest'] === 'video' ? 'test-video.mp4' : 'song.webm')
  await openLink(page, '/known/film.mov')
  await expect.poll(() => page.title()).toContain('film')
  await reaches(page, 0.5)
  expect(await page.evaluate(() => document.querySelector('video')?.videoWidth)).toBe(320)
  expect(await page.locator('.stage .audio-cover').count()).toBe(0)
}))

it('loads no more than it needs of a film whose server does not know its own tag again', () => withPage(async page => {
  // With a part of the film in its cache Chromium asks `If-Range` for the next one. A page with a route has no cache.
  await page.context().unrouteAll()
  /** Of each answer with all of the film, whether it came to its end. */
  const ended: (boolean | undefined)[] = []
  handlers.forgetful = (request, response, name) => {
    const body = contents(name)
    const headers = { ...cors, etag: 'without-quotes', 'last-modified': 'Fri, 03 Apr 2026 09:51:49 GMT' }
    if (!request.headers['if-range']) return give(request, response, body, headers)
    const nth = ended.push(undefined) - 1
    response.on('close', () => { ended[nth] = response.writableEnded })
    response.writeHead(200, { ...headers, 'content-length': body.length })
    // Chromium reads on for 16 KB before it closes a connection whose answer nobody wants, and a busy one takes its time
    const send = (at: number) => {
      if (response.destroyed) return
      if (at >= body.length) return void response.end()
      response.write(body.subarray(at, at + 100_000))
      setTimeout(send, 90, at + 100_000)
    }
    send(0)
  }
  await openLink(page, '/forgetful/long-gop.mkv')
  await reaches(page, 1)
  await expect.poll(() => ended.every(whole => whole === false)).toBe(true)
  if (!process.env.MEDIA_PLAYER_APP_ENGINE) expect(ended.length).toBeGreaterThan(0)
}))

// Safari then asks the last address for all of the film, not for a part (27.2)
it('reads a film in parts that its server sends on to another address, beside a service worker', () => withPage(async page => {
  writeFileSync(join(root, 'listens.js'), "addEventListener('fetch', () => {})")
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/listens.js')
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await page.locator('.player-app').waitFor()
  expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  let moved = 0
  handlers.moved = (_, response, name) => {
    moved++
    response.writeHead(302, { ...cors, location: host + '/file/' + name }).end()
  }
  await openLink(page, '/moved/long-gop.mkv')
  await reaches(page, 1)
  expect(await isOurs(page)).toBe(true)
  const before = moved
  await page.evaluate(() => { document.querySelector('video')!.currentTime = 24 })
  await reaches(page, 25)
  expect(moved, 'each part takes the way there again').toBe(before)
}))

it('gives up on a damaged film soon, which its server gives without leave to read it', () => withPage(async page => {
  const film = Buffer.from(contents('test-video.mp4')).fill(0, 40_000)
  handlers.damaged = (request, response) => give(request, response, film, { 'content-type': 'video/mp4' })
  await openLink(page, '/damaged/film.mp4')
  await playing(page)
  await alerts(page).toEqual([lost])
  await alerts(page).toEqual([refused])
}))

it('stops a film that Safari plays in the dark, and not one that only begins so', () => withPage(async page => {
  // how Safari counts the pictures of one that its decoder refuses, and of one whose first seconds are damaged
  const count = (until: number) => page.evaluate(until => {
    HTMLVideoElement.prototype.getVideoPlaybackQuality = function () {
      const [totalVideoFrames, corruptedVideoFrames] = this.currentTime < 0.5 ? [0, 0] : [this.currentTime < until ? 80 : 160, 82]
      return { totalVideoFrames, corruptedVideoFrames } as VideoPlaybackQuality
    }
  }, until)
  await count(2)
  await openLink(page, '/closed/test-video.mp4')
  await reaches(page, 4)
  await alerts(page).toEqual([])

  await count(Infinity)
  await openLink(page, '/closed/test-video.mp4?dark')
  await alerts(page).toEqual([refused])
  expect(await page.evaluate(() => document.querySelector('video')!.paused)).toBe(true)
  // by then they had gone
  await expect.poll(() => page.locator('.control-bar').evaluate(bar => getComputedStyle(bar).opacity)).toBe('1')
  // its sound may do
  await click(page, 'Play', '.control-bar')
  await reaches(page, await time(page) + 0.5)
  await alerts(page).toEqual([refused])
}))

it('shows what a film without a picture is called, and never the name of one with a picture', () => withPage(async page => {
  await page.evaluate(() => {
    const names = new Set<string>()
    new MutationObserver(() => {
      for (const { textContent } of document.querySelectorAll('.audio-cover strong')) names.add(textContent!)
    }).observe(document.body, { childList: true, subtree: true })
    Object.assign(window, { names })
  })
  const streams = await page.evaluate(() => document.createElement('video').canPlayType('application/vnd.apple.mpegurl'))
  for (const name of ['song.webm', 'test-video.mp4', ...streams ? ['stream/index.m3u8'] : []]) {
    await openLink(page, '/closed/' + name)
    await expect.poll(() => page.title()).toContain(name.split('/').at(-1)!.split('.')[0])
    await reaches(page, 0.5)
  }
  expect(await page.evaluate(() => [...(window as unknown as { names: Set<string> }).names])).toEqual(['song'])
}))

it('starts a link that had failed when it is pressed again', () => withPage(async page => {
  let away = true
  handlers.gone = (request, response, name) => {
    if (away) response.writeHead(404, cors).end()
    else file(request, response, name)
  }
  await openLink(page, '/gone/song.wav')
  await alerts(page).toEqual([refused])
  away = false
  await wake(page)
  await click(page, 'Back to library')
  await click(page, 'Videos', 'nav')
  await click(page, 'Music', 'nav')
  await click(page, 'Play song.wav', '.browser')
  await playing(page)
  await alerts(page).toEqual([])
}))

it('plays a film with all that the player can do though its server hides the size', () => withPage(async page => {
  const hidden = (step = Infinity): Handler => (request, response, name) => {
    if (request.method === 'HEAD') return void response.writeHead(403, { 'access-control-allow-origin': '*' }).end()
    const body = contents(name)
    const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '') ?? []
    const start = Number(from ?? 0)
    const end = Math.min(Number(to || body.length - 1), body.length - 1, start + step - 1)
    if (start > end) return void response.writeHead(416, { 'access-control-allow-origin': '*' }).end()
    response.writeHead(206, {
      'access-control-allow-origin': '*', 'content-type': 'video/mp4', 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${body.length}`,
    }).end(body.subarray(start, end + 1))
  }
  handlers.hidden = hidden()
  await openLink(page, '/hidden/test-video.mp4')
  await playing(page)
  expect(await isOurs(page)).toBe(true)
  expect(await page.evaluate(() => document.querySelector('video')!.duration)).toBeCloseTo(5, 0)

  // only the browser's own player asks for one piece after the other
  handlers.pieces = hidden(20_000)
  await openLink(page, '/pieces/test-video.mp4')
  await expect.poll(() => isOurs(page)).toBe(false)
  await playing(page)
}))
