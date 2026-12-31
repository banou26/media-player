/// <reference types="node" />
import type { Page } from 'playwright'

import { expect, it } from 'vite-plus/test'

import { click, fixture, playing, withPage } from './app.fixture'

/** Opens the site in a browser without some of what this one has. `names` are paths from the window. */
const without = async (page: Page, names: string[]) => {
  await page.addInitScript(names => {
    for (const name of names) {
      const path = name.split('.')
      const last = path.pop()!
      Reflect.deleteProperty(path.reduce((owner, part) => Reflect.get(owner, part), window as object), last)
    }
  }, names)
  await page.reload()
  await page.locator('.player-app').waitFor()
}
const give = (page: Page, name: string) => page.locator('input[type=file]').first().setInputFiles(fixture(name))

it('opens and plays in a browser of 2023', () => withPage(async page => {
  // what one of Chrome 109, Firefox 115 and Safari 16.4 does not have
  await without(page, [
    'Array.prototype.toReversed', 'Array.prototype.toSorted', 'Array.prototype.toSpliced', 'Array.prototype.with', 'Map.groupBy', 'Object.groupBy',
    'Promise.withResolvers', 'Set.prototype.union', 'Set.prototype.difference', 'Set.prototype.intersection', 'URL.canParse', 'URL.parse', 'AbortSignal.any',
    'Element.prototype.checkVisibility', 'Iterator', 'HTMLElement.prototype.popover',
  ])
  await give(page, 'test-video.mp4')
  await playing(page)
  await click(page, 'Close player')
  await page.getByText('Recently added').waitFor()

  // libav-wasm 0.8.23 bundles osra with the Promise.withResolvers ponyfill, so decoder playback works too
  await give(page, 'song.wma')
  await playing(page)
  await click(page, 'Close player')
  await page.getByText('Recently added').waitFor()

  // there a container holds what is fixed
  await page.addStyleTag({ content: '.browser { contain: layout; }' })
  const menu = page.locator('.menu:visible')
  expect(await menu.count()).toBe(0)
  await click(page, 'Actions for test-video.mp4')
  await menu.getByRole('button', { name: 'Play next' }).waitFor()
  const [opener, box] = await Promise.all([page.getByRole('button', { name: 'Actions for test-video.mp4' }).boundingBox(), menu.boundingBox()])
  expect(box!.x + box!.width).toBeCloseTo(opener!.x + opener!.width, 0)
  await page.getByText('Recently added').click()
  await expect.poll(() => menu.count()).toBe(0)

  await click(page, 'Links', 'nav')
  await click(page, 'Open link')
  await page.locator('#media-url').fill('https://films.example/film.mp4')
  expect(await page.locator('dialog').getByRole('button', { name: 'Open', exact: true }).isEnabled()).toBe(true)
}))

// Safari's Lockdown Mode has neither of the first two, an iPhone before iOS 17.1 not the third
it.each(['WebAssembly', 'AudioContext', 'MediaSource'])('plays what the browser can by itself without %s', name => withPage(async page => {
  await without(page, name === 'MediaSource' ? [name, 'ManagedMediaSource'] : [name])
  await give(page, 'test-video.mp4')
  await playing(page)
  if (name === 'AudioContext') return
  await give(page, 'song.wma')
  await page.getByText('Could not play this source').waitFor()
}))
