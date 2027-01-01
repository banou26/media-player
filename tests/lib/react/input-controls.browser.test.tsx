import { userEvent } from 'vite-plus/test/browser'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { createFakeRemoteMedia } from './remote-media.fixture'

const containers: HTMLElement[] = []
afterEach(() => {
  while (containers.length) containers.pop()!.remove()
})

const box = () => {
  const container = document.createElement('div')
  container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 960px; height: 540px;'
  document.body.append(container)
  containers.push(container)
  return { container }
}

describe('input controls', () => {
  it('shares configurable seek step across arrow keys, double-tap seek, and Shift+scroll, and adjusts volume on scroll', async () => {
    const media = createFakeRemoteMedia({ duration: 120 })
    media.advanceTo(40)
    const onSeekStepChange = vi.fn()
    const screen = await render(
      <MediaPlayer media={media} seekStep={10} onSeekStepChange={onSeekStepChange} />,
      box(),
    )
    const video = screen.container.querySelector<HTMLElement>('.video')!
    await expect.poll(() => !!video).toBe(true)

    await userEvent.keyboard('{ArrowRight}')
    await expect.poll(() => media.currentTime).toBe(50)

    // Double-tap right uses 10s step too.
    const rect = video.getBoundingClientRect()
    const rightX = rect.left + rect.width * 0.85
    const y = rect.top + rect.height / 2
    const tapRight = () => {
      video.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, pointerType: 'touch', clientX: rightX, clientY: y }))
      video.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, pointerType: 'touch', clientX: rightX, clientY: y }))
      video.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: rightX, clientY: y }))
    }
    tapRight()
    tapRight()
    await expect.poll(() => media.currentTime).toBe(60)
    await expect.poll(() => screen.container.querySelector('.gesture-seek.right')?.textContent).toBe('+10s')

    // Shift+scroll seeks by 10s.
    video.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, shiftKey: true, bubbles: true, cancelable: true }))
    await expect.poll(() => media.currentTime).toBe(70)

    // Plain scroll lowers volume, and Ctrl+wheel is left untouched for browser zoom.
    video.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }))
    await expect.poll(() => media.volume).toBeLessThan(1)
    const zoom = new WheelEvent('wheel', { deltaY: 100, ctrlKey: true, bubbles: true, cancelable: true })
    video.dispatchEvent(zoom)
    expect(zoom.defaultPrevented).toBe(false)

    // Change seek step preset to 15s inside shortcut list.
    await userEvent.keyboard('?')
    await expect.poll(() => !!screen.container.querySelector('.seek-step-pills')).toBe(true)
    const fifteen = [...screen.container.querySelectorAll<HTMLButtonElement>('.step-pill')].find((b) => b.textContent === '15s')!
    fifteen.click()
    await expect.poll(() => onSeekStepChange).toHaveBeenCalledWith(15)
  })

  it('cycles subtitles with C, toggles episodes drawer callback, and supports interactive keybind remap and reset', async () => {
    const media = createFakeRemoteMedia({ duration: 120 })
    const onDrawer = vi.fn()
    const onKeybindsChange = vi.fn()
    const screen = await render(
      <MediaPlayer
        media={media}
        episodeDrawer={{ title: 'Episode list', request: onDrawer }}
        onKeybindsChange={onKeybindsChange}
        externalSubtitles={[
          { id: 'en', language: 'en', label: 'English', format: 'srt', content: '1\n00:00:00,000 --> 00:00:10,000\nHello\n' },
        ]}
      />,
      box(),
    )
    await expect.poll(() => !!screen.container.querySelector('button.episodes')).toBe(true)
    screen.container.querySelector<HTMLButtonElement>('button.episodes')!.click()
    expect(onDrawer).toHaveBeenCalledTimes(1)

    await userEvent.keyboard('c')
    await expect.poll(() => screen.container.querySelector('.status-toast')?.textContent).toBe('English')
    await userEvent.keyboard('c')
    await expect.poll(() => screen.container.querySelector('.status-toast')?.textContent).toBe('Disable')

    // Open shortcuts, click Mute key button, press 'n', confirm remap works, then reset.
    await userEvent.keyboard('?')
    await expect.poll(() => !!screen.container.querySelector('.shortcut-list')).toBe(true)
    const muteRow = [...screen.container.querySelectorAll('.shortcut')].find((r) => r.firstElementChild?.textContent === 'Mute')!
    const muteKey = muteRow.querySelector<HTMLButtonElement>('.key')!
    muteKey.click()
    await expect.poll(() => muteKey.getAttribute('aria-pressed')).toBe('true')
    await userEvent.keyboard('n')
    await expect.poll(() => onKeybindsChange).toHaveBeenCalledWith({ mute: ['n'] })
    await expect.poll(() => muteRow.querySelector('.key')?.textContent).toBe('n')

    // Close menu and verify new key toggles mute while old key does not.
    await userEvent.keyboard('{Escape}')
    await expect.poll(() => screen.container.querySelector('.shortcut-list')).toBeNull()
    await userEvent.keyboard('n')
    await expect.poll(() => media.muted).toBe(true)

    await userEvent.keyboard('?')
    await expect.poll(() => !!screen.container.querySelector('.shortcut-reset button')).toBe(true)
    screen.container.querySelector<HTMLButtonElement>('.shortcut-reset button')!.click()
    await expect.poll(() => onKeybindsChange).toHaveBeenLastCalledWith({})
  })
})
