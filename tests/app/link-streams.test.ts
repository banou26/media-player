import { expect, it } from 'vite-plus/test'

import { wake, withPage } from './app.fixture'
import { alerts, cors, file, handlers, list, lost, openLink, reaches, refused, strict, time, types } from './links.fixture'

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
