import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { createFakeRemoteMedia } from './remote-media.fixture'
import { click, mouseTo } from './cdp-input'

let asked: string[]
beforeEach(() => {
  asked = []
  vi.spyOn(ScreenOrientation.prototype as ScreenOrientation & { lock: (to: string) => Promise<void> }, 'lock').mockImplementation((to) => {
    asked.push(to)
    // as on a computer
    return Promise.reject(new DOMException('not on this device', 'NotSupportedError'))
  })
  vi.spyOn(ScreenOrientation.prototype, 'unlock').mockImplementation(() => { asked.push('as held') })
})
afterEach(async () => {
  vi.restoreAllMocks()
  if (document.fullscreenElement) await document.exitFullscreen()
})

const mount = async (size: { videoWidth: number, videoHeight: number }, host?: { active: boolean, request: () => void }) => {
  const container = document.createElement('div')
  container.style.cssText = 'position: fixed; top: 0; left: 0; width: 960px; height: 540px;'
  document.body.append(container)
  const media = Object.assign(createFakeRemoteMedia(), size)
  const player = (fullscreen = host) => <MediaPlayer media={media} fullscreen={fullscreen} />
  const screen = await render(player(), { container })
  await expect.poll(() => !!container.querySelector('button.full-screen')).toBe(true)
  return {
    container,
    show: (videoWidth: number, videoHeight: number) => {
      Object.assign(media, { videoWidth, videoHeight })
      media.dispatchEvent(new Event('resize'))
    },
    keep: (fullscreen: typeof host) => screen.rerender(player(fullscreen)),
  }
}

it('turns a phone to a wide picture in full screen, and leaves it as it is held for an upright one', async () => {
  const { container, show } = await mount({ videoWidth: 1920, videoHeight: 1080 })
  show(1920, 1080)
  expect(asked).toEqual([])

  const button = container.querySelector('button.full-screen')!
  const { left, top, width, height } = button.getBoundingClientRect()
  const place = [left + width / 2, top + height / 2] as const
  await mouseTo(...place)
  // the page may still be laying itself out
  await expect.poll(() => button.contains(document.elementFromPoint(...place))).toBe(true)
  await click(...place)
  await expect.poll(() => asked).toEqual(['landscape'])
  expect(document.fullscreenElement).not.toBeNull()
  show(1080, 1920)
  expect(asked.at(-1)).toBe('as held')
})

it('turns it in the full screen of the page around the player too, once the next film of a list is known to be wide', async () => {
  const request = () => {}
  const { show, keep } = await mount({ videoWidth: 0, videoHeight: 0 }, { active: false, request })
  await keep({ active: true, request })
  expect(asked).toEqual([])
  show(1280, 720)
  expect(asked).toEqual(['landscape'])
  await keep({ active: false, request })
  show(1920, 1080)
  expect(asked).toEqual(['landscape'])
})
