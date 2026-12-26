/// <reference types="node" />
import type { Page } from 'playwright'

import { it } from 'vite-plus/test'

import { fixture, playing, withPage } from './app.fixture'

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

// Safari's Lockdown Mode has neither of the first two, an iPhone before iOS 17.1 not the third
it.each(['WebAssembly', 'AudioContext', 'MediaSource'])('plays what the browser can by itself without %s', name => withPage(async page => {
  await without(page, name === 'MediaSource' ? [name, 'ManagedMediaSource'] : [name])
  await give(page, 'test-video.mp4')
  await playing(page)
  if (name === 'AudioContext') return
  await give(page, 'song.wma')
  await page.getByText('Could not play this source').waitFor()
}))
