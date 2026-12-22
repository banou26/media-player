import type { DelegatedTracks } from '../../../src/lib/react/media'

import { page, server, userEvent } from 'vite-plus/test/browser'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { createFakeRemoteMedia } from './remote-media.fixture'

const added: Element[] = []
afterEach(() => { for (const element of added.splice(0)) element.remove() })

const tracks = (select: (id: string | null) => void = () => {}, english = 'English'): DelegatedTracks => ({
  selection: { options: [{ id: 'en', label: english }, { id: 'fr', label: 'French' }], selectedId: 'en', select },
})

const mount = async (select?: (id: string | null) => void, { width = 960, height = 540, quality }: { width?: number, height?: number, quality?: string } = {}) => {
  const container = document.createElement('div')
  container.style.cssText = `width: ${width}px; height: ${height}px;`
  document.body.append(container)
  added.push(container)
  const media = createFakeRemoteMedia()
  const { container: root } = await render(<MediaPlayer media={media} quality={tracks(select, quality)} subtitles={tracks()} />, { container })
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

  it('open a page at a double click, and leave what comes under the pointer there alone', async () => {
    const picked: (string | null)[] = []
    const { root } = await mount((id) => { picked.push(id) })
    ;(root.querySelector('button.settings') as HTMLElement).click()
    await expect.poll(() => !!row(root, 'Quality')).toBe(true)
    await userEvent.dblClick(row(root, 'Quality')!)
    await expect.poll(() => !!row(root, 'French')).toBe(true)
    expect(picked).toEqual([])
    await userEvent.click(row(root, 'French')!)
    await expect.poll(() => picked).toEqual(['fr'])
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

describe('a menu on a phone', () => {
  const PHONE = { width: 390, height: 220 }
  const linesOf = (element: Element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    return [...range.getClientRects()]
  }
  beforeEach(() => page.viewport(390, 844))
  afterEach(() => page.viewport(1280, 720))

  const openSubtitleSettings = async (root: Element) => {
    ;(root.querySelector('button.subtitles') as HTMLElement).click()
    await expect.poll(() => !!root.querySelector('.subtitle-options-btn')).toBe(true)
    ;(root.querySelector('.subtitle-options-btn') as HTMLElement).click()
    await expect.poll(() => !!root.querySelector('.subtitle-settings')).toBe(true)
    return root.querySelector<HTMLElement>('.subtitle-settings')!
  }

  it('is 180 px wide, or as wide as a word that does not fit in that needs', async () => {
    const { root } = await mount(undefined, PHONE)
    ;(root.querySelector('button.settings') as HTMLElement).click()
    await expect.poll(() => root.querySelector('.popover')?.getBoundingClientRect().width).toBe(180)

    const { root: long } = await mount(undefined, { ...PHONE, quality: 'Hochgeschwindigkeitsaufnahme' })
    ;(long.querySelector('button.settings') as HTMLElement).click()
    await expect.poll(() => long.querySelector('.popover')?.getBoundingClientRect().width).toBeGreaterThan(200)
    const menu = long.querySelector('.popover')!
    expect(menu.scrollWidth).toBe(menu.clientWidth)
  })

  it('keeps a value of several lines apart from its label and against the right, before a whole chevron', async () => {
    const { root } = await mount(undefined, { ...PHONE, quality: 'Highest Available in Dolby Vision' })
    ;(root.querySelector('button.settings') as HTMLElement).click()
    await expect.poll(() => !!row(root, 'Quality')).toBe(true)
    const [label, value] = [...row(root, 'Quality')!.children]
    const lines = linesOf(value!.querySelector('.secondary')!)
    expect(lines.length).toBeGreaterThan(1)
    for (const line of lines) {
      expect(line.right).toBeCloseTo(lines[0]!.right, 0)
      expect(line.left - linesOf(label!)[0]!.right).toBeGreaterThanOrEqual(6)
    }
    expect(value!.querySelector('svg')!.getBoundingClientRect().width).toBe(24)
  })

  it('leaves a name and its value on one line as long as 6 px fit between them, as in English', async () => {
    const { root } = await mount(undefined, PHONE)
    ;(root.querySelector('button.settings') as HTMLElement).click()
    await expect.poll(() => !!row(root, 'Playback speed')).toBe(true)
    const speed = row(root, 'Playback speed')!
    const menu = speed.parentElement!
    menu.style.minWidth = '300px'
    const line = speed.offsetHeight
    const room = linesOf(speed.querySelector('.secondary')!)[0]!.left - linesOf(speed.firstElementChild!)[0]!.right
    menu.style.minWidth = `${Math.ceil(300 - room + 6)}px`
    expect(speed.offsetHeight).toBe(line)
  })

  it('shows what the keyboard goes back to below its title, which stays at the top', async () => {
    const { root } = await mount(undefined, PHONE)
    const menu = await openSubtitleSettings(root)
    const title = menu.querySelector<HTMLElement>('.back')!
    ;[...menu.querySelectorAll<HTMLElement>('button')].at(-1)!.focus()
    const covered: (string | null)[] = []
    for (let step = 0; step < 20 && document.activeElement !== title; step++) {
      if (document.activeElement!.getBoundingClientRect().top < title.getBoundingClientRect().bottom) covered.push(document.activeElement!.textContent)
      await userEvent.tab({ shift: true })
    }
    expect(document.activeElement).toBe(title)
    expect(covered).toEqual([])
  })

  // Playwright's wheel in Firefox does not go through what obeys `overscroll-behavior`, on any page
  it.skipIf(server.browser === 'firefox')('leaves the page behind it where it is when it is scrolled on past its end', async () => {
    const { root } = await mount(undefined, PHONE)
    const behind = document.createElement('div')
    behind.style.height = '3000px'
    // fixed, or a wheel over it would first bring it back into view
    behind.innerHTML = '<p style="position: fixed; top: 400px">The page</p>'
    document.body.append(behind)
    added.push(behind)
    const menu = await openSubtitleSettings(root)
    menu.scrollTop = menu.scrollHeight
    expect(menu.scrollTop).toBeGreaterThan(0)
    await userEvent.wheel(menu, { delta: { y: 1000 } })
    // the control: a wheel over the page moves it, and by no more than its own turn
    await userEvent.wheel(behind.firstElementChild!, { delta: { y: 100 } })
    await expect.poll(() => window.scrollY).toBe(100)
  })
})
