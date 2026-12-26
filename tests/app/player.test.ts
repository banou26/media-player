import type { Page } from 'playwright'

import { expect, it } from 'vite-plus/test'

import { chooseFolder, click, fixture, playing, stored, wake, withPage } from './app.fixture'

const buttons = (view: Page, root: string) =>
  expect.poll(() => view.locator(root + ' button').evaluateAll(all => all.map(button => button.ariaLabel ?? button.textContent)))

it('has the whole player in a window of its own, and the way to the library in the page', () => withPage(async page => {
  await chooseFolder(page, 'Films', Object.fromEntries(['A', 'B', 'C', 'D', 'E'].map(name => [name + '.mp4', '/normalizer-aac.mp4'])))
  await click(page, 'Play B.mp4')
  await playing(page)
  await wake(page)
  const [pip] = await Promise.all([page.context().waitForEvent('page'), click(page, 'Picture in picture')])
  const controls = ['Pause', 'Previous', 'Next', 'Mute', 'Subtitles', 'Settings', 'Picture in picture']
  await buttons(pip, 'body').toEqual(controls)
  await buttons(page, '.stage').toEqual(['Exit picture in picture', 'Back to library', 'Browse library', 'Show queue', 'Close player'])
  // what each frame of the window shows of the page
  const strays = await pip.evaluateHandle(() => {
    const seen = new Set<string>()
    const look = () => {
      for (const { className } of document.querySelectorAll('.mini, .player-head')) seen.add(className)
      requestAnimationFrame(look)
    }
    look()
    return seen
  })
  const next = async () => {
    const video = await pip.evaluateHandle(() => document.querySelector('video'))
    await pip.getByRole('button', { name: 'Next' }).press('Enter')
    await pip.waitForFunction(video => document.querySelector('video') !== video, video)
    await buttons(pip, 'body').toEqual(controls)
    expect(await strays.evaluate(seen => [...seen])).toEqual([])
  }
  await next()

  await click(page, 'Back to library')
  await page.locator('.browser').waitFor()
  await buttons(page, '.stage').toEqual(['Exit picture in picture'])
  await buttons(pip, 'body').toEqual(controls)
  await next()
  await pip.keyboard.press('Space')
  await buttons(pip, 'body').toEqual(['Play', ...controls.slice(1)])

  await click(page, 'Exit picture in picture')
  await buttons(page, '.stage').toEqual(['Expand player', 'Play', 'D', 'Next', 'Toggle queue', 'Close player'])
}))

it('names the player and its film to a screen reader', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles(fixture('test-video.mp4'))
  await playing(page)
  await wake(page)
  await page.getByRole('region', { name: 'Player' }).getByRole('heading', { level: 1, name: 'test-video.mp4' }).waitFor({ timeout: 5_000 })
}))

it('keeps the screen on for a film of our own decoder in its own window, and in the page once that is closed', () => withPage(async page => {
  // the browser's own locks, as long as each is held
  await page.context().addInitScript(() => {
    const locks: Set<WakeLockSentinel> = window.opener?.locks ?? new Set()
    Object.assign(window, { locks })
    const { prototype } = WakeLock
    const { request } = prototype
    prototype.request = async function (type) {
      const lock = await request.call(this, type)
      locks.add(lock)
      lock.addEventListener('release', () => locks.delete(lock))
      return lock
    }
  })
  await page.reload()
  const held = () => page.evaluate(() => (window as unknown as { locks: Set<object> }).locks.size)
  await page.locator('input[type=file]').setInputFiles(fixture('software-mpeg4.mkv'))
  await playing(page)
  await page.evaluate(() => { document.querySelector('video')!.playbackRate = 0.1 })
  await expect.poll(held).toBe(1)
  await wake(page)
  const [pip] = await Promise.all([page.context().waitForEvent('page'), click(page, 'Picture in picture')])
  await pip.locator('.control-bar').waitFor()
  await pip.keyboard.press('Space')
  await expect.poll(held).toBe(0)
  await pip.keyboard.press('Space')
  await expect.poll(held).toBe(1)
  await pip.close()
  await playing(page)
  await page.waitForTimeout(300)
  await expect.poll(held).toBe(1)
}))

it('takes the mark off a watched film only once it has played for a minute again', () => withPage(async page => {
  const mark = page.getByTitle('Watched')
  const go = (time: number, speed = 1) => page.evaluate(([time, speed]) => {
    const video = document.querySelector('video')!
    Object.assign(video, { currentTime: time, playbackRate: speed })
    void video.play()
  }, [time, speed])
  const past = (time: number) => page.waitForFunction(time => {
    const { ended, currentTime } = document.querySelector('video')!
    return !ended && currentTime > time
  }, time)
  await chooseFolder(page, 'Films', { 'A.mkv': '/anime-chapters.mkv' })
  await click(page, 'Actions for A.mkv')
  await click(page, 'Mark as watched')
  await click(page, 'Play A.mkv')
  await playing(page)
  await wake(page)
  await click(page, 'Back to library')
  await go(30)
  await past(31)
  expect(await mark.count()).toBe(1)
  await go(0, 8)
  await mark.waitFor({ state: 'detached' })
  await click(page, 'Pause', '.mini')
  expect(await page.evaluate(() => document.querySelector('video')!.currentTime)).toBeGreaterThan(50)
  await click(page, 'Home', 'nav')
  const place = page.getByRole('button', { name: 'Continue playing' })
  await place.waitFor()

  const end = async () => {
    await go(99)
    await page.waitForFunction(() => document.querySelector('video')!.ended)
    await place.waitFor({ state: 'detached' })
  }
  await end()
  await go(46)
  await place.waitFor()
  expect(await mark.count()).toBe(0)

  await end()
  await click(page, 'Play', '.mini')
  await past(1)
  expect(await mark.count()).toBe(1)
  await click(page, 'Actions for A.mkv')
  await click(page, 'Mark as unwatched')
  await place.waitFor()
}))

it('keeps no trace of a film that plays on after another tab has cleared the library', () => withPage(async page => {
  const other = await page.context().newPage()
  await other.goto(page.url())
  await other.locator('.player-app').waitFor()
  await chooseFolder(page, 'Films', { 'A.mp4': '/normalizer-aac.mp4' })
  await click(page, 'Play A.mp4')
  await stored(page, 'history').toContain('A.mp4')
  await wake(page)
  await click(page, 'Back to library')

  await click(other, 'Settings', 'nav')
  await click(other, 'Storage and privacy', 'dialog')
  await click(other, 'Clear library', 'dialog')
  await click(other, 'Clear library', 'dialog')
  await page.locator('.welcome').waitFor()
  await page.evaluate(() => { document.querySelector('video')!.pause() })
  // saved after anything the film leaves
  await click(page, 'New playlist', 'nav')
  await page.fill('#playlist-name', 'Weekend')
  await click(page, 'Create playlist', 'dialog')
  await stored(page, 'library').toContain('Weekend')
  await stored(page, 'history').toBe('{}')
}))

it('keeps its buttons clear of the two that Safari lays over a page in full screen on an iPad', () => withPage(async page => {
  await page.setViewportSize({ width: 820, height: 1180 })
  await page.locator('input[type=file]').setInputFiles(fixture('test-video.mp4'))
  await playing(page)
  const highest = () => page.locator('.player-app :is(button, input):not(.drawer-shade):visible').evaluateAll(all =>
    Math.min(...all.map(one => one.getBoundingClientRect().top)))
  const before = await highest()
  // Safari's end 79 px from the top. It tells that once the page is in full screen, and still does afterwards (iPadOS 26.5, 2026-12-23).
  await page.evaluate(() => {
    const rules = [...document.styleSheets].flatMap(({ cssRules }) => [...cssRules]).map(({ cssText }) => cssText).join('\n')
    document.head.append(Object.assign(document.createElement('style'), {
      textContent: rules.replaceAll(/env\(fullscreen-inset-top, ?env\(.*?\)\)/g, '79px'),
    }))
  })
  await wake(page)
  await click(page, 'Full screen')
  await page.waitForFunction(() => !!document.fullscreenElement)
  for (const name of ['Browse library', 'Show navigation', 'Close sidebar', 'Close library', 'Show queue', 'Close queue']) {
    const button = page.getByRole('button', { name, exact: true })
    await button.waitFor()
    expect(await highest(), 'with ' + name).toBeGreaterThanOrEqual(79)
    await button.click()
  }
  await page.evaluate(() => document.exitFullscreen())
  await expect.poll(highest).toBe(before)
}))
