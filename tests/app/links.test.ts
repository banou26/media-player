/// <reference types="node" />
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { Page } from 'playwright'

import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vite-plus/test'

import { click, fixture, likeSafari, playing, root, titles, wake, wave, withPage } from './app.fixture'

type Handler = (request: IncomingMessage, response: ServerResponse, name: string) => void

const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range' }
const types: Record<string, string> = {
  mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', wav: 'audio/wav', ts: 'video/mp2t', m3u8: 'application/vnd.apple.mpegurl',
}
const song = wave({}, 96_000 * 60, 96_000)
const contents = (name: string) => name === 'song.wav' ? song : readFileSync(fixture(name))

/** Gives a file as an ordinary server does. */
const give = (request: IncomingMessage, response: ServerResponse, body: Buffer, headers: Record<string, string>) => {
  const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '') ?? []
  const start = Number(from ?? 0)
  const end = Math.min(Number(to || body.length - 1), body.length - 1)
  response.writeHead(from ? 206 : 200, {
    'accept-ranges': 'bytes', 'content-length': end - start + 1, ...from && { 'content-range': `bytes ${start}-${end}/${body.length}` }, ...headers,
  })
  response.end(request.method === 'HEAD' ? undefined : body.subarray(start, end + 1))
}
const file: Handler = (request, response, name) =>
  give(request, response, contents(name), { ...cors, 'content-type': types[name.split('.').at(-1)!] })

/** Gives a file without leave for a page to read it, so that the browser's own player gets it. */
const closed: Handler = (request, response, name) => give(request, response, contents(name), { 'content-type': types[name.split('.').at(-1)!] })

const handlers: Record<string, Handler> = { file, closed }
let server: Server
let host: string
beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.method === 'OPTIONS') return response.writeHead(204, { ...cors, 'access-control-allow-headers': 'range' }).end()
    const [, mode, ...path] = new URL(request.url!, 'http://localhost').pathname.split('/')
    const handler = handlers[mode]
    if (handler) handler(request, response, path.join('/'))
    else response.writeHead(404, cors).end()
  })
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  host = 'http://127.0.0.1:' + (server.address() as { port: number }).port
})
afterAll(() => {
  server.closeAllConnections()
  server.close()
})

let away = false
beforeEach(() => { away = false })
const list = (lines: string[]) => ['#EXTM3U', ...lines].join('\n') + '\n'

const openLink = (page: Page, path: string) => page.evaluate(url => {
  const clipboardData = new DataTransfer()
  clipboardData.setData('text', url)
  const event = new ClipboardEvent('paste', { bubbles: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })
  document.dispatchEvent(event)
}, new URL(path, host).href)
const time = (page: Page) => page.evaluate(() => document.querySelector<HTMLMediaElement>('.stage video, .stage audio')?.currentTime ?? 0)
const reaches = (page: Page, seconds: number) => expect.poll(() => time(page), { timeout: 20_000 }).toBeGreaterThan(seconds)
const alerts = (page: Page, timeout = 10_000) => expect.poll(() => page.locator('.stage [role=alert]').allTextContents(), { timeout })
/** Which kind of player has the film: the browser's own plays the link itself. */
const isOurs = (page: Page) => page.evaluate(() => document.querySelector('.stage video')!.getAttribute('src')!.startsWith('blob:'))
const lost = 'No connection. Trying again.'
const refused = 'Could not play this source. Try another file or link.'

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

it('leaves a film that a phone took upright to Safari\'s own player, which alone turns it in full screen too', () => withPage(async page => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' }))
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
}))

it('plays a song that was saved as a film, and shows a mov that only the browser can decode', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles(fixture('song.webm'))
  await playing(page)
  expect(await page.locator('.stage audio').count()).toBe(1)

  // for the player's own decoder a film in ProRes has no picture, and Safari shows it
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
  const whole: ServerResponse[] = []
  handlers.forgetful = (request, response, name) => {
    const body = contents(name)
    const headers = { ...cors, etag: 'without-quotes', 'last-modified': 'Fri, 03 Apr 2026 09:51:49 GMT' }
    if (!request.headers['if-range']) return give(request, response, body, headers)
    whole.push(response)
    // Chromium reads on for 16 KB before it closes a connection whose answer nobody wants
    response.writeHead(200, { ...headers, 'content-length': body.length }).write(body.subarray(0, 100_000))
    setTimeout(() => response.destroyed || response.end(body.subarray(100_000)), 500)
  }
  await openLink(page, '/forgetful/long-gop.mkv')
  await reaches(page, 1)
  expect(whole.map(response => response.writableEnded)).toEqual(whole.map(() => false))
  if (!process.env.MEDIA_PLAYER_APP_ENGINE) expect(whole.length).toBeGreaterThan(0)
}))

it('goes on where a song was once its server is back, playing or paused', () => withPage(async page => {
  // the first answer ends early, and with the server away nothing comes after it
  let cut = true
  let refusals = 0
  handlers.radio = (request, response) => {
    if (away) {
      refusals++
      return void response.writeHead(503, cors).end()
    }
    const [, from] = /^bytes=(\d+)-/.exec(request.headers.range ?? '') ?? []
    if (!cut || !from) return file(request, response, 'song.wav')
    const start = Number(from)
    response.writeHead(206, { ...cors, 'content-type': 'audio/wav', 'content-length': song.length - start, 'content-range': `bytes ${start}-${song.length - 1}/${song.length}` })
    // nothing behind that, however often the browser asks
    response.write(song.subarray(start, 500_000))
    setTimeout(() => {
      away = true
      response.destroy()
    }, 500)
  }
  for (const paused of [false, true]) {
    cut = true
    away = false
    refusals = 0
    await openLink(page, '/radio/song.wav')
    await playing(page)
    await page.evaluate(paused => {
      const audio = document.querySelector('audio')!
      audio.currentTime = 3
      if (paused) audio.pause()
    }, paused)
    await alerts(page).toEqual([lost])
    const reached = await time(page)
    expect(reached).toBeGreaterThan(2.9)
    // the first try comes too early
    await expect.poll(() => refusals, { timeout: 20_000 }).toBeGreaterThan(1)
    cut = away = false
    await alerts(page, 30_000).toEqual([])
    if (paused) await page.waitForTimeout(1000)
    else await reaches(page, reached + 1)
    expect(await page.evaluate(() => document.querySelector('audio')!.paused)).toBe(paused)
    if (paused) expect(await time(page)).toBeCloseTo(reached, 1)
  }
}), 60_000)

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
  away = true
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

/** Takes so many requests of a kind in five seconds, those it refuses among them, as many servers do. */
const strict = (most: number, counts = (_name: string) => true) => {
  const asked: number[] = []
  let refused = 0
  const handler: Handler = (request, response, name) => {
    if (!counts(name)) return file(request, response, name)
    const now = Date.now()
    asked.push(now)
    if (asked.filter(at => at > now - 5_000).length <= most) return file(request, response, name)
    refused++
    response.writeHead(429, cors).end()
  }
  return { handler, refused: () => refused }
}

it('plays on from a server that counts what it is asked', () => withPage(async page => {
  const { handler, refused } = strict(6)
  handlers.strict = handler
  await openLink(page, '/strict/normalizer-flac.mkv')
  await playing(page)
  await page.evaluate(() => { document.querySelector('video')!.playbackRate = 2 })
  await expect.poll(refused).toBeGreaterThan(0)
  await expect.poll(() => time(page), { timeout: 60_000 }).toBeGreaterThan(30)
  await alerts(page).toEqual([])
  expect(refused()).toBeLessThan(20)
}), 90_000)

it('waits with a film and a song for a server that is busy as they are opened, and asks it ever less', () => withPage(async page => {
  const waiting = page.locator('.notifications').getByText('No connection. Waiting to open test-video.mp4')
  let asked = 0
  handlers.busy = (request, response, name) => {
    if (!away) return file(request, response, name)
    // the browser's own player asks as well
    if (request.method === 'HEAD' || request.headers.range === 'bytes=0-1023') asked++
    response.writeHead(429, cors).end()
  }
  for (const [path, shown] of [['test-video.mp4', () => waiting.waitFor()], ['song.wav', () => alerts(page).toEqual([lost])]] as const) {
    away = true
    asked = 0
    await openLink(page, '/busy/' + path)
    await shown()
    await page.waitForTimeout(4_500)
    // at once, after one second and after two more
    expect(asked).toBe(3)
    away = false
    await playing(page)
    await alerts(page).toEqual([])
  }
}))

it('goes on in the queue past a film and a song whose server stays busy', () => withPage(async page => {
  await page.evaluate(() => {
    const { setTimeout } = window
    Object.assign(window, { setTimeout: (act: () => void, ms = 0) => setTimeout(act, ms > 900 ? ms / 20 : ms) })
  })
  handlers.full = (request, response, name) => {
    if (request.url!.endsWith('Four')) file(request, response, name)
    else response.writeHead(503, cors).end()
  }
  await queue(page, ['One', 'Film', 'Song', 'Four'], 'full')
  await nearEnd(page)
  await current(page).toBe('Four')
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

it('waits for the pieces of a stream that a busy server holds back', () => withPage(async page => {
  const { handler, refused } = strict(6, name => name.endsWith('.ts'))
  handlers.crowded = (request, response, name) => handler(request, response, 'stream/' + name)
  await openLink(page, '/crowded/index.m3u8')
  await expect.poll(refused).toBeGreaterThan(0)
  const times: number[] = []
  await expect.poll(async () => {
    times.push(await time(page))
    return times.at(-1)
  }, { timeout: 60_000, interval: 200 }).toBeGreaterThan(14)
  // it never jumps
  expect(Math.max(...times.slice(1).map((now, index) => now - times[index]))).toBeLessThan(1.5)
}), 90_000)

it('goes past pieces that a stream has lost', () => withPage(async page => {
  handlers.holes = (request, response, name) => {
    if (/^[56]\.ts$/.test(name)) response.writeHead(404, cors).end()
    else file(request, response, 'stream/' + name)
  }
  await openLink(page, '/holes/index.m3u8')
  await reaches(page, 9)
  await alerts(page).toEqual([])
}))

it('says that a stream is live, and goes on with it once its server is back', () => withPage(async page => {
  const born = Date.now()
  handlers.live = (request, response, name) => {
    if (away) return void response.writeHead(503, cors).end()
    if (name !== 'index.m3u8') return file(request, response, 'stream/' + name)
    const last = Math.min(Math.floor((Date.now() - born) / 1000) + 5, 29)
    const pieces = Array.from({ length: 6 }, (_, index) => last - 5 + index)
    response.writeHead(200, { ...cors, 'content-type': types.m3u8, 'cache-control': 'no-store' }).end(list([
      '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:1', '#EXT-X-MEDIA-SEQUENCE:' + pieces[0], ...pieces.flatMap(piece => ['#EXTINF:1.0,', piece + '.ts']),
    ]))
  }
  await openLink(page, '/live/index.m3u8')
  await reaches(page, 1)
  await wake(page)
  await page.locator('.control-bar').getByText('Live', { exact: true }).waitFor()
  away = true
  await alerts(page, 30_000).toEqual([lost])
  const reached = await time(page)
  away = false
  await reaches(page, reached + 2)
  await alerts(page).toEqual([])
}), 90_000)

it('leaves a stream that no page may read to the browser', () => withPage(async page => {
  await openLink(page, '/closed/stream/index.m3u8')
  if (await page.evaluate(() => document.createElement('video').canPlayType('application/vnd.apple.mpegurl'))) await reaches(page, 1)
  else await alerts(page).toEqual([refused])
}))

const nearEnd = (page: Page) => page.evaluate(() => {
  const video = document.querySelector('video')!
  video.currentTime = video.duration - 0.25
})
const current = (page: Page) => expect.poll(() => page.title().then(title => title.replace(' - FKN Player', '')), { timeout: 15_000 })
const queue = async (page: Page, names: string[], mode = 'file') => {
  handlers.queue = (_, response) => {
    response.writeHead(200, cors).end(list(names.flatMap(name =>
      ['#EXTINF:5,' + name, `${host}/${name === names[0] ? 'file' : mode}/${name.endsWith('ong') ? 'song.wav' : 'test-video.mp4'}?${name}`])))
  }
  await openLink(page, '/queue/all.m3u')
  await click(page, 'Play ' + names[0])
  await current(page).toBe(names[0])
  await playing(page)
}

it('goes on by itself from film to film and song to song, however late the server answers', () => withPage(async page => {
  await likeSafari(page)
  // longer after the end of one than a new element may start by itself
  handlers.late = (request, response, name) => {
    setTimeout(() => file(request, response, name), request.headers.range === 'bytes=0-1023' ? 1500 : 0)
  }
  const names = ['Film', 'Same film', 'Song', 'Another song', 'Film again']
  handlers.mixed = (_, response) => {
    response.writeHead(200, cors).end(list(names.flatMap(name =>
      ['#EXTINF:5,' + name, `${host}/late/${name.endsWith('ong') ? 'song.wav' : 'test-video.mp4'}?${name}`])))
  }
  await openLink(page, '/mixed/all.m3u')
  await click(page, 'Play Film')
  const speeds: number[] = []
  for (const name of names) {
    await current(page).toBe(name)
    await playing(page)
    speeds.push(await page.evaluate(() => {
      const media = document.querySelector<HTMLMediaElement>('.stage video, .stage audio')!
      const { playbackRate } = media
      media.playbackRate += 0.25
      media.currentTime = media.duration - 0.5
      return playbackRate
    }))
  }
  expect(speeds, 'each comes at the speed chosen for the one before').toEqual([1, 1.25, 1.5, 1.75, 2])
}), 60_000)

it('waits with the queue for a network', () => withPage(async page => {
  // On the site a browser keeps the decoder. Playwright turns the cache off, and the previews can ask for it late.
  await page.route('**/libav*.wasm*', route => route.fulfill({ path: join(root, new URL(route.request().url()).pathname) }))
  const waiting = page.locator('.notifications').getByText('No connection. Waiting to open Two')
  await queue(page, ['One', 'Two', 'Three'])
  await page.context().setOffline(true)
  await nearEnd(page)
  await waiting.waitFor()
  await page.waitForTimeout(700)
  expect(await page.title()).toBe('One - FKN Player')
  await page.context().setOffline(false)
  await current(page).toBe('Two')
  await playing(page)

  // the network goes away once the link has answered and the decoder is there
  handlers.vanishing = (request, response, name) => {
    if (request.headers.range === 'bytes=0-1023') return file(request, response, name)
    void page.context().setOffline(true)
    response.destroy()
  }
  await queue(page, ['One', 'Two', 'Three'], 'vanishing')
  await nearEnd(page)
  await waiting.waitFor()
  handlers.vanishing = file
  await page.context().setOffline(false)
  await current(page).toBe('Two')
  await playing(page)
}), 60_000)

it('goes on in the queue past a link whose server never answers', () => withPage(async page => {
  await page.evaluate(() => {
    const { timeout } = AbortSignal
    AbortSignal.timeout = ms => timeout.call(AbortSignal, ms / 20)
    // WebKit does not say that the time is over
    const { fetch } = window
    window.fetch = (input, init) => fetch(input, init).catch(cause => {
      throw init?.signal?.aborted ? new DOMException('Fetch is aborted', 'AbortError') : cause
    })
  })
  handlers.silent = (request, response, name) => { if (!request.url!.endsWith('Two')) file(request, response, name) }
  await queue(page, ['One', 'Two', 'Three'], 'silent')
  await nearEnd(page)
  await current(page).toBe('Three')
}))

it('goes on in the queue past a link to a film that is damaged from somewhere on', () => withPage(async page => {
  const film = Buffer.from(contents('test-video.mp4')).fill(0, 40_000)
  handlers.hurt = (request, response, name) => {
    if (request.url!.endsWith('Two')) give(request, response, film, { ...cors, 'content-type': 'video/mp4' })
    else file(request, response, name)
  }
  await queue(page, ['One', 'Two', 'Three'], 'hurt')
  await nearEnd(page)
  await current(page).toBe('Two')
  await playing(page)
  await current(page).toBe('Three')
}))
