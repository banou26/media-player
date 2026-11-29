import type { ExternalSubtitleTrack } from '../../../src/lib/react/video-player'

import { afterEach, describe, expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { isChromiumEngine } from '../../../src/lib/react/components/chrome'
import { playerAssets } from '../../../src/asset-urls'
import { createFakeRemoteMedia } from './remote-media.fixture'

const containers: HTMLElement[] = []

const sized = (width = 960, height = 540) => {
  const container = document.createElement('div')
  container.style.cssText = `width: ${width}px; height: ${height}px;`
  document.body.append(container)
  containers.push(container)
  return { container }
}

const makeTracks = (count: number): ExternalSubtitleTrack[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `ext-${index + 1}`,
    language: index % 2 === 0 ? 'fr' : 'en',
    label: `Subtitle Track ${index + 1} (OpenSubtitles · Release)`,
    format: 'srt',
    content: '1\n00:00:00,000 --> 00:00:05,000\nLine\n',
  }))

afterEach(() => {
  while (containers.length) containers.pop()!.remove()
})

describe('subtitle menu sizing and sticky bars', () => {
  it('opens taller and wider on desktop with sticky opaque header/action and footer controls', async () => {
    const screen = await render(
      <MediaPlayer
        media={createFakeRemoteMedia()}
        externalSubtitles={makeTracks(10)}
        browseSubtitles={{ request: () => {} }}
      />,
      sized(960, 540),
    )
    await expect.poll(() => !!screen.container.querySelector('button.subtitles'), { timeout: 5_000 }).toBe(true)
    ;(screen.container.querySelector('button.subtitles') as HTMLElement).click()
    await expect.poll(() => !!screen.container.querySelector('.popover.track-list .track-footer-action'), { timeout: 5_000 }).toBe(true)

    const player = screen.container.firstElementChild!.getBoundingClientRect()
    const menu = screen.container.querySelector('.popover.track-list') as HTMLElement
    const back = menu.querySelector('.back') as HTMLElement
    const footer = menu.querySelector('.track-footer-action') as HTMLElement
    const options = menu.querySelector('.subtitle-options-btn') as HTMLElement

    const menuBox = menu.getBoundingClientRect()
    expect(menuBox.height).toBeGreaterThanOrEqual(280)
    expect(menuBox.width).toBeGreaterThanOrEqual(300)
    expect(menuBox.top).toBeGreaterThanOrEqual(player.top)
    expect(menuBox.bottom).toBeLessThanOrEqual(player.bottom)

    expect(getComputedStyle(back).position).toBe('sticky')
    expect(getComputedStyle(back).backgroundColor).toBe('rgb(28, 28, 28)')
    expect(getComputedStyle(footer).position).toBe('sticky')
    expect(getComputedStyle(footer).backgroundColor).toBe('rgb(28, 28, 28)')
    expect(menu.querySelector('.back svg')).toBeNull()

    menu.scrollTop = menu.scrollHeight
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))

    const afterMenuBox = menu.getBoundingClientRect()
    const afterBackBox = back.getBoundingClientRect()
    const afterFooterBox = footer.getBoundingClientRect()
    const afterOptionsBox = options.getBoundingClientRect()
    expect(Math.round(afterBackBox.top)).toBe(Math.round(afterMenuBox.top))
    expect(afterOptionsBox.top).toBeGreaterThanOrEqual(afterBackBox.top)
    expect(afterOptionsBox.bottom).toBeLessThanOrEqual(afterBackBox.bottom)
    expect(Math.round(afterFooterBox.bottom)).toBe(Math.round(afterMenuBox.bottom))
  })

  it('stays clamped inside a short player', async () => {
    const screen = await render(
      <MediaPlayer
        media={createFakeRemoteMedia()}
        externalSubtitles={makeTracks(10)}
        browseSubtitles={{ request: () => {} }}
      />,
      sized(360, 220),
    )
    await expect.poll(() => !!screen.container.querySelector('button.subtitles'), { timeout: 5_000 }).toBe(true)
    ;(screen.container.querySelector('button.subtitles') as HTMLElement).click()
    await expect.poll(() => !!screen.container.querySelector('.popover.track-list'), { timeout: 5_000 }).toBe(true)

    const player = screen.container.firstElementChild!.getBoundingClientRect()
    const menuBox = screen.container.querySelector('.popover.track-list')!.getBoundingClientRect()
    expect(menuBox.top).toBeGreaterThanOrEqual(player.top)
    expect(menuBox.bottom).toBeLessThanOrEqual(player.bottom)
    expect(menuBox.left).toBeGreaterThanOrEqual(player.left)
    expect(menuBox.right).toBeLessThanOrEqual(player.right)
  })
})

describe('Chromium windowed video compositing filter', () => {
  it('identifies Chromium-family engines without matching Safari or Firefox', () => {
    expect(isChromiumEngine({ userAgent: 'Mozilla/5.0 Chrome/158.0.0.0 Safari/537.36', vendor: 'Google Inc.' }, {})).toBe(true)
    expect(isChromiumEngine({ userAgent: 'Mozilla/5.0 Chromium/158.0.8127.88 Safari/537.36', vendor: '' }, {})).toBe(true)
    expect(isChromiumEngine({ userAgent: 'Mozilla/5.0 HeadlessChrome/145.0.0.0 Safari/537.36', vendor: '' }, {})).toBe(true)
    expect(isChromiumEngine({ userAgent: 'Mozilla/5.0 Version/27.2 Safari/605.1.15', vendor: 'Apple Computer, Inc.' }, {})).toBe(false)
    expect(isChromiumEngine({ userAgent: 'Mozilla/5.0 Gecko/20100101 Firefox/157.0', vendor: '' }, {})).toBe(false)
  })

  it('applies opacity(0.999) to subtitles and windowed local video element only', async () => {
    const screen = await render(
      <MediaPlayer
        {...playerAssets}
        fullscreen={{ active: false, request: () => {} }}
      />,
      sized(960, 540),
    )
    await expect.poll(() => !!screen.container.querySelector('.subtitles'), { timeout: 5_000 }).toBe(true)

    const subtitles = screen.container.querySelector('.subtitles') as HTMLElement
    const videoBox = screen.container.querySelector('.video') as HTMLElement
    const videoEl = screen.container.querySelector('.video > video') as HTMLElement

    expect(getComputedStyle(subtitles).filter).toBe('opacity(0.999)')
    expect(getComputedStyle(videoBox).filter).toBe('none')
    expect(getComputedStyle(videoEl).filter).toBe('opacity(0.999)')
    expect(getComputedStyle(videoBox).zIndex).toBe('auto')

    await screen.rerender(
      <MediaPlayer
        {...playerAssets}
        fullscreen={{ active: true, request: () => {} }}
      />,
    )
    expect(getComputedStyle(subtitles).filter).toBe('opacity(0.999)')
    expect(getComputedStyle(videoBox).filter).toBe('none')
    expect(getComputedStyle(videoEl).filter).toBe('none')

    const remoteScreen = await render(
      <MediaPlayer
        media={createFakeRemoteMedia()}
        fullscreen={{ active: false, request: () => {} }}
      />,
      sized(960, 540),
    )
    await expect.poll(() => !!remoteScreen.container.querySelector('.subtitles'), { timeout: 5_000 }).toBe(true)
    expect(getComputedStyle(remoteScreen.container.querySelector('.subtitles')!).filter).toBe('opacity(0.999)')
    expect(getComputedStyle(remoteScreen.container.querySelector('.video')!).filter).toBe('none')
  })

  it('keeps inline child overlays above control bar in windowed Chromium mode', async () => {
    const screen = await render(
      <MediaPlayer
        {...playerAssets}
        fullscreen={{ active: false, request: () => {} }}
      >
        <div
          data-testid="inline-modal"
          style={{ position: 'absolute', inset: 0, zIndex: 3 }}
        />
      </MediaPlayer>,
      sized(960, 540),
    )
    await expect.poll(() => !!screen.container.querySelector('.control-bar button'), { timeout: 5_000 }).toBe(true)

    const modal = screen.container.querySelector('[data-testid="inline-modal"]') as HTMLElement
    const controlButton = screen.container.querySelector('.control-bar button') as HTMLElement
    const rect = controlButton.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    expect(modal.contains(hit)).toBe(true)
  })
})
