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
