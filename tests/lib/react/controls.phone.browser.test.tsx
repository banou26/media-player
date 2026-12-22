import type { MediaPlayerRemoteOptions } from '../../../src/lib'

import { beforeAll, expect, it } from 'vite-plus/test'
import { cdp, page } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { createFakeRemoteMedia } from './remote-media.fixture'

beforeAll(async () => {
  await page.viewport(360, 800)
  await cdp().send('Emulation.setTouchEmulationEnabled', { enabled: true })
  expect(matchMedia('(pointer: coarse)').matches).toBe(true)
})

const mount = async ({ duration, ...props }: { duration?: number } & Omit<MediaPlayerRemoteOptions, 'media'>) => {
  const container = document.createElement('div')
  container.style.cssText = 'position: fixed; top: 0; left: 0; width: 360px; height: 203px;'
  document.body.append(container)
  await render(<MediaPlayer media={createFakeRemoteMedia({ duration })} {...props} />, { container })
  const all = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)]
  await expect.poll(() => all('.control-bar button').length).toBeGreaterThan(0)
  return { container, all }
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
