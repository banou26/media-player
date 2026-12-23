import type { Page } from 'playwright'

import { expect, it } from 'vite-plus/test'

import { chooseFolder, click, playing, wake, withPage } from './app.fixture'

const buttons = (view: Page, root: string) =>
  expect.poll(() => view.locator(root + ' button').evaluateAll(all => all.map(button => button.ariaLabel ?? button.textContent)))

it('has the whole player in a window of its own, and the way to the library in the page', () => withPage(async page => {
  await chooseFolder(page, 'Films', { 'A.mp4': '/normalizer-aac.mp4', 'B.mp4': '/normalizer-aac.mp4' })
  await click(page, 'Play A.mp4')
  await playing(page)
  await wake(page)
  const [pip] = await Promise.all([page.context().waitForEvent('page'), click(page, 'Picture in picture')])
  const controls = ['Pause', 'Next', 'Mute', 'Subtitles', 'Settings', 'Picture in picture']
  await buttons(pip, 'body').toEqual(controls)
  await buttons(page, '.stage').toEqual(['Exit picture in picture', 'Back to library', 'Browse library', 'Show queue', 'Close player'])

  await click(page, 'Back to library')
  await page.locator('.browser').waitFor()
  await buttons(page, '.stage').toEqual(['Exit picture in picture'])
  await buttons(pip, 'body').toEqual(controls)
  await pip.keyboard.press('Space')
  await buttons(pip, 'body').toEqual(['Play', ...controls.slice(1)])

  await click(page, 'Exit picture in picture')
  await buttons(page, '.stage').toEqual(['Expand player', 'Play', 'A', 'Next', 'Toggle queue', 'Close player'])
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
  await page.getByRole('button', { name: 'Continue playing' }).waitFor()

  await go(99)
  await page.waitForFunction(() => document.querySelector('video')!.ended)
  await click(page, 'Play', '.mini')
  await past(1)
  expect(await mark.count()).toBe(1)
}))
