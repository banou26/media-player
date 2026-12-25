/// <reference types="node" />
import type { Page } from 'playwright'

import { expect, it } from 'vite-plus/test'

import { chooseFolder, click, likeSafari, playing, wake, withPage } from './app.fixture'

const jump = (page: Page, seconds: number) => page.evaluate(seconds => { document.querySelector('audio')!.currentTime = seconds }, seconds)

/** Adds an analyser to the element of all songs. Safari's engine gives it nothing of what a MediaSource plays. */
const listen = (page: Page) => page.evaluate(async () => {
  const context = new AudioContext()
  const analyser = context.createAnalyser()
  analyser.fftSize = 16384
  analyser.smoothingTimeConstant = 0
  context.createMediaElementSource(document.querySelector('audio')!).connect(analyser).connect(context.destination)
  await context.resume()
  const bins = new Float32Array(analyser.frequencyBinCount)
  const pitch = () => {
    analyser.getFloatFrequencyData(bins)
    return bins.indexOf(Math.max(...bins)) * context.sampleRate / analyser.fftSize
  }
  Object.assign(window, { pitch })
})
const deaf = process.env.MEDIA_PLAYER_APP_ENGINE === 'webkit'
/** Waits for the sound that belongs to a place, or to one after it: it begins at 300 Hz and goes up by 5 every second. */
const hears = (page: Page, from: number) => expect.poll(() => page.evaluate(deaf => {
  const { currentTime } = document.querySelector('audio')!
  const { pitch } = window as unknown as { pitch: () => number }
  return deaf || Math.abs(pitch() - 300 - 5 * Math.floor(currentTime)) < 4 ? currentTime : 0
}, deaf)).toBeGreaterThan(from)

it('plays a song that no browser knows, from every place that a person jumps to', () => withPage(async page => {
  await chooseFolder(page, 'Songs', { 'Song.wma': '/song.wma' })
  await click(page, 'Play Song.wma')
  await playing(page)
  await listen(page)
  for (const place of [80, 20, 85]) {
    await jump(page, place)
    await hears(page, place)
  }
}))

it('goes from one such song to the next without a tap, and plays one over and over', () => withPage(async page => {
  await likeSafari(page)
  await chooseFolder(page, 'Songs', { '1.wma': '/song.wma', '2.wma': '/song.wma' })
  await click(page, 'Play 1.wma')
  await playing(page)
  await jump(page, 89)
  await expect.poll(() => page.title()).toBe('2 - FKN Player')
  await playing(page)

  await wake(page)
  await click(page, 'Show queue')
  await click(page, 'Repeat off')
  await click(page, 'Repeat all')
  await jump(page, 89)
  await page.waitForFunction(() => {
    const { currentTime, paused } = document.querySelector('audio')!
    return !paused && currentTime > 0.2 && currentTime < 60
  })
  expect(await page.title()).toBe('2 - FKN Player')
}))

it('plays the sound of a film file that has no picture, in a format that no browser knows', () => withPage(async page => {
  await chooseFolder(page, 'Films', { 'One.mkv': '/song.wma', 'Two.mov': '/song.wma' })
  for (const name of ['One', 'Two']) {
    await page.locator('body').getByRole('button', { name: 'Play ' + name }).click()
    await page.waitForFunction(() => document.querySelector<HTMLMediaElement>('.stage audio, .stage video')?.currentTime)
    await expect.poll(() => page.locator('.audio-cover').allTextContents()).toEqual([name])
    expect(await page.getByText('Could not').count()).toBe(0)
    await wake(page)
    await click(page, 'Close player')
  }
}))

it('says that it cannot show the picture of a film in a format it does not know or that is damaged, and plays the sound', () => withPage(async page => {
  await chooseFolder(page, 'Films', { 'Game.avi': '/unknown-picture.avi', 'Tape.avi': '/broken-picture.avi' })
  for (const [name, said] of [['Game', '“Game.avi” (ZMBV).'], ['Tape', '“Tape.avi”.']]) {
    await page.locator('body').getByRole('button', { name: `Play ${name}.avi` }).click()
    await page.getByText('Could not show the picture of ' + said).waitFor()
    await expect.poll(() => page.locator('.audio-cover').allTextContents()).toEqual([name])
    await playing(page)
    await wake(page)
    await click(page, 'Close player')
  }
}))

it('lets go of the decoder of a song that is closed or does not play', () => withPage(async page => {
  await chooseFolder(page, 'Songs', { 'Song.wma': '/song.wma' })
  // as it starts, and once it plays
  for (const plays of [false, true]) {
    await click(page, 'Play Song.wma')
    await expect.poll(() => page.workers().length).toBeGreaterThan(0)
    if (plays) await playing(page)
    await click(page, 'Close player')
    await expect.poll(() => page.workers().length).toBe(0)
  }
  await page.locator('input[type=file]').setInputFiles({ name: 'Broken.wma', mimeType: '', buffer: Buffer.from('nothing at all') })
  await page.locator('.stage').getByText('Could not play this source. Try another file or link.').waitFor()
  await expect.poll(() => page.workers().length).toBe(0)
}))
