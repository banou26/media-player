import type { DelegatedTracks } from '../../../src/lib/react/media'

import { userEvent } from 'vitest/browser'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { createFakeRemoteMedia } from './remote-media.fixture'

const added: Element[] = []
afterEach(() => { for (const element of added.splice(0)) element.remove() })

const tracks = (select: (id: string | null) => void = () => {}): DelegatedTracks => ({
  selection: { options: [{ id: 'en', label: 'English' }, { id: 'fr', label: 'French' }], selectedId: 'en', select },
})

const mount = async (select?: (id: string | null) => void) => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  added.push(container)
  const media = createFakeRemoteMedia()
  const { container: root } = await render(<MediaPlayer media={media} quality={tracks(select)} subtitles={tracks()} />, { container })
  await expect.poll(() => !!root.querySelector('button.subtitles'), { timeout: 5_000 }).toBe(true)
  const { calls } = media
  return { root, toggles: () => calls.filter((call) => call === 'play' || call === 'pause') }
}

/** Real Tab presses, since a menu only moves the focus for someone who came with the keyboard. */
const tabTo = async (find: () => Element | null) => {
  for (let step = 0; step < 40 && document.activeElement !== find(); step++) await userEvent.tab()
  expect(document.activeElement).toBe(find())
}
const row = (root: Element, text: string) =>
  [...root.querySelectorAll<HTMLElement>('.popover > div')].find((element) => element.textContent?.startsWith(text)) ?? null
const focused = () => document.activeElement?.textContent

describe('the menus of the control bar', () => {
  it('open, go through their pages and close from the keyboard, and give the focus back', async () => {
    const picked: (string | null)[] = []
    const { root, toggles } = await mount((id) => { picked.push(id) })
    await tabTo(() => root.querySelector('button.settings'))
    await userEvent.keyboard('{Enter}')
    await expect.poll(focused).toBe('Subtitles')
    await tabTo(() => row(root, 'Quality'))

    await userEvent.keyboard(' ')
    await expect.poll(focused).toBe('Quality')
    await tabTo(() => row(root, 'French'))
    await userEvent.keyboard('{Enter}')
    expect(picked).toEqual(['fr'])
    await expect.poll(() => root.querySelector('.popover')).toBeNull()
    expect(toggles()).toEqual([])
  })

  it('close once the focus has left them, so there is never more than one', async () => {
    const { root } = await mount()
    const open = () => root.querySelectorAll('.popover').length
    await tabTo(() => root.querySelector('button.subtitles'))
    await userEvent.keyboard('{Enter}')
    await expect.poll(open).toBe(1)
    await tabTo(() => root.querySelector('button.settings'))
    await expect.poll(open).toBe(0)
    await userEvent.keyboard('{Enter}')
    await expect.poll(focused).toBe('Subtitles')
    expect(open()).toBe(1)
  })

  it('leave Escape to nobody else while one is open', async () => {
    const heard: string[] = []
    const page = (event: KeyboardEvent) => { heard.push(event.key) }
    window.addEventListener('keydown', page)
    try {
      const { root } = await mount()
      ;(root.querySelector('button.settings') as HTMLElement).click()
      await expect.poll(() => !!row(root, 'Quality')).toBe(true)
      row(root, 'Quality')!.click()
      await expect.poll(() => !!row(root, 'French')).toBe(true)

      await userEvent.keyboard('{Escape}')
      await expect.poll(() => !!row(root, 'Playback speed')).toBe(true)
      await userEvent.keyboard('{Escape}')
      await expect.poll(() => root.querySelector('.popover')).toBeNull()
      expect(document.activeElement).toBe(root.querySelector('button.settings'))
      expect(heard).toEqual([])

      await userEvent.keyboard('{Escape}')
      expect(heard).toEqual(['Escape'])
    } finally {
      window.removeEventListener('keydown', page)
    }
  })

  it('press the focused button of a page with Space, and leave playback alone', async () => {
    const { root, toggles } = await mount()
    ;(root.querySelector('button.subtitles') as HTMLElement).click()
    await expect.poll(() => !!root.querySelector('.subtitle-options-btn')).toBe(true)
    ;(root.querySelector('.subtitle-options-btn') as HTMLElement).click()
    await expect.poll(() => !!root.querySelector('.subtitle-settings')).toBe(true)
    ;([...root.querySelectorAll('.sub-pill')].find((pill) => pill.textContent === '+0.5s') as HTMLElement).focus()
    await userEvent.keyboard(' ')
    await expect.poll(() => root.querySelector('.offset-readout')?.textContent).toBe('+0.5s')
    expect(toggles()).toEqual([])
  })

  it('show the chosen background as chosen, with its name readable', async () => {
    const { root } = await mount()
    ;(root.querySelector('button.subtitles') as HTMLElement).click()
    await expect.poll(() => !!root.querySelector('.subtitle-options-btn')).toBe(true)
    ;(root.querySelector('.subtitle-options-btn') as HTMLElement).click()
    await expect.poll(() => !!root.querySelector('.sub-pill[aria-pressed="true"]')).toBe(true)
    const pill = getComputedStyle(root.querySelector('.sub-pill[aria-pressed="true"]')!)
    expect([pill.backgroundColor, pill.color]).toEqual(['rgb(255, 255, 255)', 'rgb(28, 28, 28)'])
    const head = root.querySelector('.setting-head')!
    const [name, value] = [...head.children].map((element) => element.getBoundingClientRect())
    expect(value!.left - name!.right).toBeGreaterThan(20)
  })

  it('show every row of the settings where the player is tall enough', async () => {
    const { root } = await mount()
    ;(root.querySelector('button.settings') as HTMLElement).click()
    await expect.poll(() => !!root.querySelector('.popover.menu')).toBe(true)
    const menu = root.querySelector<HTMLElement>('.popover.menu')!
    // the rows of a file with everything to set
    menu.insertAdjacentHTML('beforeend', '<div style="height: 240px"></div>')
    expect(menu.clientHeight).toBeGreaterThan(380)
    expect(menu.scrollHeight).toBe(menu.clientHeight)
  })
})
