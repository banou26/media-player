import type { MediaPlayerRemoteOptions } from '../../../src/lib'

import { beforeAll, expect, it } from 'vite-plus/test'
import { cdp, page } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { installPhoneBack } from '../../phone-back'
import { tap, touch } from './cdp-input'
import { createFakeRemoteMedia } from './remote-media.fixture'

beforeAll(async () => {
  // no higher than the page around it, which would scale it, and move every touch
  await page.viewport(360, 720)
  await cdp().send('Emulation.setTouchEmulationEnabled', { enabled: true })
  expect(matchMedia('(pointer: coarse)').matches).toBe(true)
})

const mount = async ({ duration, ...props }: { duration?: number } & Omit<MediaPlayerRemoteOptions, 'media'>) => {
  const container = document.createElement('div')
  container.style.cssText = 'position: fixed; top: 0; left: 0; width: 360px; height: 203px;'
  document.body.append(container)
  const media = createFakeRemoteMedia({ duration })
  await render(<MediaPlayer media={media} {...props} />, { container })
  const all = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)]
  await expect.poll(() => all('.control-bar button').length).toBeGreaterThan(0)
  return { container, media, all }
}

it('fits every control in, with the offer to skip above the seek bar', async () => {
  const step = { request: () => {} }
  const { container, all } = await mount({
    // an hour long clock
    duration: 7510,
    chapters: [{ start: 0, end: 90, title: 'Opening' }, { start: 90, end: 7510, title: 'Episode' }],
    episodeNavigation: { previous: step, next: step },
  })
  const { left, right, top, bottom } = container.getBoundingClientRect()
  const outside = all('.control-bar .actions :is(button, .time)').filter((control) => {
    const at = control.getBoundingClientRect()
    return at.left < left || at.right > right || at.top < top || at.bottom > bottom
  })
  expect(outside.map((control) => control.className)).toEqual([])
  const [skip] = all('.skip-chapter')
  await expect.poll(() => getComputedStyle(skip).visibility).toBe('visible')
  expect(skip.getBoundingClientRect().bottom).toBeLessThan(all('.progress-bar')[0].getBoundingClientRect().top)
})

it('gives every field in a menu letters that an iPhone does not zoom in on', async () => {
  const { all } = await mount({ duration: 60, bookmarks: [{ time: 5 }], onBookmarksChange: () => {} })
  all('button.settings')[0].click()
  await expect.poll(() => all('.popover > div').some((row) => row.textContent === 'Chapters')).toBe(true)
  all('.popover > div').find((row) => row.textContent === 'Chapters')!.click()
  await expect.poll(() => all('.moment button').length).toBeGreaterThan(0)
  all('.moment button')[0].click()
  await expect.poll(() => all('.popover input').length).toBe(1)
  const other = document.createElement('input')
  other.style.fontSize = '12px'
  all('.popover')[0].append(other)
  expect(all('.popover input').map((field) => getComputedStyle(field).fontSize)).toEqual(['16px', '16px'])
})

it('has subtitle settings that are large enough for a finger', async () => {
  const { all } = await mount({
    externalSubtitles: [{ id: 'one', language: 'en', label: 'One', format: 'srt', content: '1\n00:00:01,000 --> 00:01:00,000\nA line\n' }],
  })
  await expect.poll(() => all('button.subtitles').length).toBe(1)
  all('button.subtitles')[0].click()
  await expect.poll(() => all('.subtitle-options-btn').length).toBe(1)
  all('.subtitle-options-btn')[0].click()
  await expect.poll(() => all('.sub-pill').length).toBeGreaterThan(3)
  expect(Math.min(...all('.sub-pill').map((pill) => pill.getBoundingClientRect().height))).toBeGreaterThanOrEqual(36)
})

it('keeps the seek bar out of the sides, where a swipe is Back, and moves nothing for a touch that the phone takes away', async () => {
  const { media, all } = await mount({ duration: 1200 })
  media.advanceTo(600)
  const { left, right, top } = all('.progress-bar')[0].getBoundingClientRect()
  expect(Math.min(left, 360 - right)).toBeGreaterThanOrEqual(30)
  // the row below begins and ends where it does
  const icons = all('.control-bar .actions button svg').map((icon) => icon.getBoundingClientRect())
  expect([icons[0].left, icons.at(-1)!.right]).toEqual([left, right])
  await touch('touchStart', [right - 5, top])
  await touch('touchCancel')
  await new Promise(requestAnimationFrame)
  expect(media.currentTime).toBe(600)
  await touch('touchStart', [right - 5, top])
  await touch('touchMove', [right - 100, top])
  await expect.poll(() => media.currentTime).not.toBe(600)
  await touch('touchCancel')
  await expect.poll(() => media.currentTime).toBe(600)
})

it('closes a menu page by page with Back, by a swipe from the side too', async () => {
  installPhoneBack()
  const { all } = await mount({ duration: 1200 })
  const row = (text: string) => all('.popover > div').find((element) => element.textContent!.startsWith(text))
  all('button.settings')[0].click()
  await expect.poll(() => row('Playback speed')).toBeTruthy()
  row('Playback speed')!.click()
  await expect.poll(() => all('.playback-rate').length).toBe(1)
  await touch('touchStart', [5, 5])
  await touch('touchCancel')
  expect(window.phoneBack()).toBe(true)
  await expect.poll(() => row('Playback speed')).toBeTruthy()
  expect(window.phoneBack()).toBe(true)
  await expect.poll(() => all('.popover').length).toBe(0)
  expect(window.phoneBack()).toBe(false)

  all('button.settings')[0].click()
  await expect.poll(() => all('.popover').length).toBe(1)
  await tap(5, 5)
  await expect.poll(() => all('.popover').length).toBe(0)
})
