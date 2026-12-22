import type { PlaybackErrorEntry, SourceState } from '../../../src/lib/react/source-feature'

import { afterEach, describe, expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer, { usePlayer } from '../../../src/lib/index'
import { mediaPlayer } from '../../../src/lib/remote'
import { createFakeRemoteMedia } from './remote-media.fixture'

const containers: HTMLElement[] = []
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  for (const container of containers.splice(0)) container.remove()
})

const makeBox = () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  containers.push(container)
  return container
}

const StoreProbe = ({ onReady }: { onReady: (api: { blurMenus: () => void, setSourceState: (partial: Partial<SourceState>) => void }) => void }) => {
  const blurMenus = usePlayer((state) => state.blurMenus)
  const setSourceState = usePlayer((state) => state.setSourceState)
  onReady({ blurMenus, setSourceState })
  return null
}

describe('player menu blur dismissal', () => {
  it('closes Settings, Subtitles, and Errors menus via menuBlurSeq prop and resets submenus', async () => {
    const media = createFakeRemoteMedia({ duration: 120 })
    const errors: PlaybackErrorEntry[] = [
      { at: Date.now(), lastAt: Date.now(), count: 1, message: 'test failure', recovered: false },
    ]
    let api: { blurMenus: () => void, setSourceState: (partial: Partial<SourceState>) => void } | undefined

    const view = (seq: number) => (
      <MediaPlayer
        media={media}
        menuBlurSeq={seq}
        externalSubtitles={[{ id: 'en', language: 'en', label: 'English', format: 'srt', content: '1\n00:00:01,000 --> 00:00:02,000\nhi\n' }]}
      >
        <StoreProbe onReady={(next) => { api = next }} />
      </MediaPlayer>
    )

    const screen = await render(view(0), { container: makeBox() })
    await expect.poll(() => !!screen.container.querySelector('button.settings')).toBe(true)

    // Open Settings and enter Playback speed submenu
    ;(screen.container.querySelector('button.settings') as HTMLButtonElement).click()
    await expect.poll(() => !!screen.container.querySelector('.popover.menu')).toBe(true)
    ;[...screen.container.querySelectorAll<HTMLElement>('.popover.menu > div')].find((row) => row.textContent?.startsWith('Playback speed'))!.click()
    await expect.poll(() => !!screen.container.querySelector('.popover.playback-rate')).toBe(true)

    await screen.rerender(view(1))
    await expect.poll(() => !!screen.container.querySelector('.popover')).toBe(false)

    // Reopening Settings starts back at top menu
    ;(screen.container.querySelector('button.settings') as HTMLButtonElement).click()
    await expect.poll(() => !!screen.container.querySelector('.popover.menu')).toBe(true)
    ;(screen.container.querySelector('button.settings') as HTMLButtonElement).click()
    await expect.poll(() => !!screen.container.querySelector('.popover')).toBe(false)

    // Open Subtitles and enter Subtitle settings submenu
    await expect.poll(() => !!screen.container.querySelector('button.subtitles')).toBe(true)
    ;(screen.container.querySelector('button.subtitles') as HTMLButtonElement).click()
    await expect.poll(() => !!screen.container.querySelector('button.subtitle-options-btn')).toBe(true)
    ;(screen.container.querySelector('button.subtitle-options-btn') as HTMLButtonElement).click()
    await expect.poll(() => !!screen.container.querySelector('.popover.subtitle-settings')).toBe(true)

    await screen.rerender(view(2))
    await expect.poll(() => !!screen.container.querySelector('.popover')).toBe(false)

    // Errors popover closes on menuBlurSeq bump
    api!.setSourceState({ playbackErrors: errors })
    await expect.poll(() => !!screen.container.querySelector('button.errors')).toBe(true)
    ;(screen.container.querySelector('button.errors') as HTMLButtonElement).click()
    await expect.poll(() => !!screen.container.querySelector('.popover.error-list')).toBe(true)

    await screen.rerender(view(3))
    await expect.poll(() => !!screen.container.querySelector('.popover')).toBe(false)
  })

  it('closes open menus on store blurMenus() even without media and on window blur', async () => {
    let blurMenus: (() => void) | undefined
    const screen = await render(
      <MediaPlayer media={null}>
        <StoreProbe onReady={(api) => { blurMenus = api.blurMenus }} />
      </MediaPlayer>,
      { container: makeBox() },
    )
    await expect.poll(() => !!screen.container.querySelector('button.settings') && !!blurMenus).toBe(true)

    ;(screen.container.querySelector('button.settings') as HTMLButtonElement).click()
    await expect.poll(() => !!screen.container.querySelector('.popover.menu')).toBe(true)
    blurMenus!()
    await expect.poll(() => !!screen.container.querySelector('.popover')).toBe(false)

    ;(screen.container.querySelector('button.settings') as HTMLButtonElement).click()
    await expect.poll(() => !!screen.container.querySelector('.popover.menu')).toBe(true)
    window.dispatchEvent(new Event('blur'))
    await expect.poll(() => !!screen.container.querySelector('.popover')).toBe(false)
  })

  it('closes exposed player menus via remote mediaPlayer handle blurMenus() over MessagePort', async () => {
    const media = createFakeRemoteMedia({ duration: 120 })
    const { port1, port2 } = new MessageChannel()
    cleanups.push(() => { port1.close(); port2.close() })

    const screen = await render(
      <MediaPlayer media={media} expose={{ transport: port1 }} />,
      { container: makeBox() },
    )
    const mirror = mediaPlayer(port2)
    cleanups.push(mirror.destroy)
    await mirror.ready

    await expect.poll(() => !!screen.container.querySelector('button.settings')).toBe(true)
    ;(screen.container.querySelector('button.settings') as HTMLButtonElement).click()
    await expect.poll(() => !!screen.container.querySelector('.popover.menu')).toBe(true)

    mirror.blurMenus()
    await expect.poll(() => !!screen.container.querySelector('.popover.menu')).toBe(false)
  })

  it('dismisses open menus inside an embedded iframe when the parent document clicks outside', async () => {
    const wrapper = document.createElement('div')
    wrapper.style.cssText = 'display: flex; gap: 16px;'
    const outsideButton = document.createElement('button')
    outsideButton.type = 'button'
    outsideButton.textContent = 'Outside parent control'
    const iframe = document.createElement('iframe')
    iframe.style.cssText = 'width: 640px; height: 360px; border: 0;'
    iframe.src = '/tests/lib/react/menu-blur-frame.html'
    wrapper.append(outsideButton, iframe)
    document.body.append(wrapper)
    containers.push(wrapper)

    const mirror = mediaPlayer(iframe, { origin: location.origin })
    cleanups.push(mirror.destroy)
    await mirror.ready

    const frameDoc = () => iframe.contentDocument!
    await expect.poll(() => !!frameDoc()?.querySelector('button.settings'), { timeout: 10_000 }).toBe(true)

    const settingsBtn = frameDoc().querySelector('button.settings') as HTMLButtonElement
    settingsBtn.click()
    await expect.poll(() => !!frameDoc().querySelector('.popover.menu')).toBe(true)

    // Clicking outside the iframe in the parent page sends blurMenus over the remote channel
    outsideButton.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    await expect.poll(() => !!frameDoc().querySelector('.popover.menu'), { timeout: 5_000 }).toBe(false)

    // Reopen and also verify direct mirror.blurMenus() across the real iframe channel
    settingsBtn.click()
    await expect.poll(() => !!frameDoc().querySelector('.popover.menu')).toBe(true)
    mirror.blurMenus()
    await expect.poll(() => !!frameDoc().querySelector('.popover.menu'), { timeout: 5_000 }).toBe(false)
  })
})
