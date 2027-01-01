import { userEvent } from 'vite-plus/test/browser'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import { playerAssets } from '../../../src/asset-urls'
import { canDeband } from '../../../src/lib'
import MediaPlayer from '../../../src/lib/react/video-player'

const containers: HTMLElement[] = []
afterEach(() => {
  while (containers.length) containers.pop()!.remove()
  localStorage.removeItem('media-player.deband')
  localStorage.removeItem('media-player.anime4k')
  vi.restoreAllMocks()
})

const localSource = async () => {
  const blob = await (await fetch('/test-video.mkv')).blob()
  return {
    size: blob.size,
    read: (offset: number, length: number) => blob.slice(offset, offset + length).arrayBuffer(),
    ...playerAssets,
    thumbnailsEnabled: false,
    normalizeVolume: false,
  }
}

const mountLocal = async (title = 'Extra test') => {
  const container = document.createElement('div')
  container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 960px; height: 540px;'
  document.body.append(container)
  containers.push(container)
  const src = await localSource()
  const screen = await render(<MediaPlayer {...src} title={title} />, { container })
  await expect.poll(() => !!screen.container.querySelector('video')?.readyState, { timeout: 20_000 }).toBe(true)
  return screen
}

describe('video extras', () => {
  it('toggles Stats for Nerds via Shift+I and Details menu, and toggles Minimal UI via Picture menu', async () => {
    const screen = await mountLocal('Demo Film')

    // Open Stats for Nerds with Shift+I.
    await userEvent.keyboard('{Shift>}i{/Shift}')
    await expect.poll(() => !!screen.container.querySelector('.stats-overlay')).toBe(true)
    const text = () => screen.container.querySelector('.stats-overlay')?.textContent ?? ''
    await expect.poll(() => text().includes('Resolution') && text().includes('Buffer') && text().includes('Codecs')).toBe(true)

    // Close via close button.
    screen.container.querySelector<HTMLButtonElement>('.stats-close')!.click()
    await expect.poll(() => screen.container.querySelector('.stats-overlay')).toBeNull()

    // Toggle via Details menu switch.
    await userEvent.click(screen.container.querySelector<HTMLButtonElement>('button.settings')!)
    await expect.poll(() => !!screen.container.querySelector('.popover.menu')).toBe(true)
    const detailsRow = [...screen.container.querySelectorAll<HTMLElement>('.popover.menu > div')]
      .find((row) => row.firstElementChild?.textContent === 'Details')!
    detailsRow.click()
    await expect.poll(() => !!screen.container.querySelector('.popover [role="switch"]')).toBe(true)
    screen.container.querySelector<HTMLElement>('.popover [role="switch"]')!.click()
    await expect.poll(() => !!screen.container.querySelector('.stats-overlay')).toBe(true)

    // Back to settings -> Picture -> toggle Minimal UI.
    screen.container.querySelector<HTMLButtonElement>('.popover .back')!.click()
    await expect.poll(() => !!screen.container.querySelector('.popover.menu')).toBe(true)
    const pictureRow = [...screen.container.querySelectorAll<HTMLElement>('.popover.menu > div')]
      .find((row) => row.firstElementChild?.textContent === 'Picture')!
    pictureRow.click()
    await expect.poll(() => [...screen.container.querySelectorAll<HTMLElement>('.popover [role="switch"]')].some((el) => el.textContent?.includes('Minimal UI'))).toBe(true)
    const minimalSwitch = [...screen.container.querySelectorAll<HTMLElement>('.popover [role="switch"]')]
      .find((el) => el.textContent?.includes('Minimal UI'))!
    minimalSwitch.click()
    await expect.poll(() => screen.container.querySelector('[data-minimal-ui="true"]')).not.toBeNull()
    expect(getComputedStyle(screen.container.querySelector('.title')!).display).toBe('none')

    // Toggle Deband switch when WebGL is available.
    if (canDeband()) {
      screen.container.querySelector<HTMLButtonElement>('.popover .back')!.click()
      await expect.poll(() => [...screen.container.querySelectorAll<HTMLElement>('.popover [role="switch"]')].some((el) => el.textContent === 'Deband')).toBe(true)
      const debandSwitch = [...screen.container.querySelectorAll<HTMLElement>('.popover [role="switch"]')]
        .find((el) => el.textContent === 'Deband')!
      debandSwitch.click()
      await expect.poll(() => !!screen.container.querySelector('canvas[data-video-layer]')).toBe(true)
    }
  }, 60_000)
})
