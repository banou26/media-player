import { expect, it } from 'vite-plus/test'

import { playing, withPage } from './app.fixture'
import { alerts, cors, file, handlers, hurry, lost, openLink, reaches, song, strict, time } from './links.fixture'

it('goes on where a song was once its server is back, playing or paused', () => withPage(async page => {
  // the first answer ends early, and with the server away nothing comes after it
  let cut = true
  let away = false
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

it('goes on with a song that no browser knows once its server is back', () => withPage(async page => {
  let away = false
  handlers.flaky = (request, response, name) => {
    if (away) response.writeHead(503, cors).end()
    else file(request, response, name)
  }
  await openLink(page, '/flaky/song.wma')
  await playing(page)
  await hurry(page)
  away = true
  await page.evaluate(() => { document.querySelector('audio')!.currentTime = 80 })
  await alerts(page).toEqual([lost])
  away = false
  await reaches(page, 80.5)
  await alerts(page).toEqual([])
}))

it('plays on from a server that counts what it is asked', () => withPage(async page => {
  const { handler, refused } = strict(6)
  handlers.strict = handler
  await openLink(page, '/strict/normalizer-flac.mkv')
  await playing(page)
  await page.evaluate(() => { document.querySelector('video')!.playbackRate = 4 })
  await expect.poll(refused).toBeGreaterThan(0)
  // two reads further, each of 13 s of the film
  await expect.poll(() => time(page), { timeout: 60_000 }).toBeGreaterThan(30)
  await alerts(page).toEqual([])
  expect(refused()).toBeLessThan(20)
}), 90_000)

it('waits with a film and a song for a server that is busy as they are opened, and asks it ever less', () => withPage(async page => {
  const waiting = page.locator('.notifications').getByText('No connection. Waiting to open test-video.mp4')
  let asked: number[] = []
  let away = true
  handlers.busy = (request, response, name) => {
    if (!away) return file(request, response, name)
    // the browser's own player asks as well
    if (request.method === 'HEAD' || request.headers.range === 'bytes=0-1023') asked.push(performance.now())
    response.writeHead(429, cors).end()
  }
  await hurry(page)
  for (const [path, shown] of [['test-video.mp4', () => waiting.waitFor()], ['song.wav', () => alerts(page).toEqual([lost])]] as const) {
    away = true
    asked = []
    await openLink(page, '/busy/' + path)
    await shown()
    await expect.poll(() => asked.length).toBeGreaterThan(4)
    // rests of 1, 2, 4 and 8 s
    expect(asked[4]! - asked[0]!).toBeGreaterThan(15_000 / 20 - 50)
    away = false
    await playing(page)
    await alerts(page).toEqual([])
  }
}))
