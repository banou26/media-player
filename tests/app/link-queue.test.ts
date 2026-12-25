/// <reference types="node" />
import type { Page } from 'playwright'

import { join } from 'node:path'
import { expect, it } from 'vite-plus/test'

import { click, current as title, likeSafari, nearEnd, playing, root, withPage } from './app.fixture'
import { contents, cors, file, give, handlers, host, list, openLink } from './links.fixture'

const current = (page: Page) => expect.poll(() => title(page), { timeout: 15_000 })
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
