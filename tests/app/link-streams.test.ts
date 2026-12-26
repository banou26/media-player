import { expect, it } from 'vite-plus/test'

import { wake, withPage } from './app.fixture'
import { alerts, cors, file, handlers, list, lost, openLink, reaches, refused, strict, time, types } from './links.fixture'

it('reports an offline stream only when playback needs a missing piece', () => withPage(async page => {
  let drop: (() => void) | undefined
  let offline = false
  handlers.interrupted = (request, response, name) => {
    if (offline) return void response.destroy()
    if (name === '9.ts' && !drop) drop = () => response.destroy()
    else file(request, response, 'stream/' + name)
  }
  await openLink(page, '/interrupted/index.m3u8')
  await reaches(page, 0.2)
  await expect.poll(() => drop).toBeDefined()
  offline = true
  await page.context().setOffline(true)
  drop!()
  await reaches(page, await time(page) + 0.3)
  await alerts(page).toEqual([])
  await page.evaluate(() => { document.querySelector('video')!.currentTime = 20 })
  await alerts(page).toEqual([lost])
  offline = false
  await page.context().setOffline(false)
  await reaches(page, 21)
  expect(await time(page)).toBeLessThan(26)
  await alerts(page).toEqual([])
}), 60_000)

it('checks whether a stalled stream is slow or its server is gone', () => withPage(async page => {
  const held: (() => void)[] = []
  let slow = true
  let away = false
  let reply: (() => void) | undefined
  handlers.slow = (request, response, name) => {
    if (away && request.method === 'HEAD') {
      reply = () => response.writeHead(503, cors).end()
      return
    }
    const send = () => file(request, response, 'stream/' + name)
    if (slow && parseInt(name) >= 9) held.push(send)
    else send()
  }
  await openLink(page, '/slow/index.m3u8')
  await reaches(page, 0.2)
  await page.evaluate(() => { document.querySelector('video')!.currentTime = 20 })
  await page.waitForFunction(() => document.querySelector('video')!.readyState < HTMLMediaElement.HAVE_FUTURE_DATA)
  await expect.poll(() => held.length).toBeGreaterThan(0)
  // The browser sends this even when the server has accepted every request.
  const signal = (type: string) => page.evaluate(type => document.querySelector('video')!.dispatchEvent(new Event(type)), type)
  const checked = page.waitForResponse(response => response.request().method() === 'HEAD' && response.url().endsWith('/slow/index.m3u8'))
  await signal('stalled')
  await checked
  expect(await page.locator('.stage [role=alert]').allTextContents()).toEqual([])
  await signal('progress')
  away = true
  await signal('stalled')
  await expect.poll(() => reply).toBeDefined()
  // Progress on an earlier piece can arrive while the server is still answering.
  await signal('progress')
  reply!()
  await alerts(page).toEqual([lost])
  away = slow = false
  for (const send of held) send()
  await reaches(page, 21)
  await alerts(page).toEqual([])
}))

it('waits for the pieces of a stream that a busy server holds back', () => withPage(async page => {
  // where one takes 4, Safari's own player stops for good (WebKit 26.5, 2026-12-25)
  const { handler, refused } = strict(5, name => name.endsWith('.ts'))
  handlers.crowded = (request, response, name) => handler(request, response, 'stream/' + name)
  await openLink(page, '/crowded/index.m3u8')
  await expect.poll(refused).toBeGreaterThan(0)
  const times: number[] = []
  await expect.poll(async () => {
    times.push(await time(page))
    return times.at(-1)
  }, { timeout: 60_000, interval: 200 }).toBeGreaterThan(5.5)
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
  let away = false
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
