import type { DelegatedTracks } from '../../../src/lib/react/media'

import { describe, expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { createFakeRemoteMedia } from './remote-media.fixture'

/**
 * Subtitles, one click from the bar, and in the settings menu as well.
 *
 * Audio stays behind the gear only: switching it is rare, and on a source that owns its own player it is slow enough to
 * be a considered act.
 */
const sized = () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  return { container }
}

const tracks = (
  select: DelegatedTracks['selection']['select'],
  over: Partial<DelegatedTracks['selection']> = {},
): DelegatedTracks => ({
  selection: {
    options: [{ id: 'en', label: 'English' }, { id: 'ja', label: 'Japanese' }],
    selectedId: 'en',
    select,
    ...over,
  },
})

const rowsOf = (root: Element) =>
  [...root.querySelectorAll('.track-list > div')].map((row) => row.textContent)

describe('the subtitles button', () => {
  it('is offered only when there is something to caption with', async () => {
    const withTracks = await render(
      <MediaPlayer media={createFakeRemoteMedia()} subtitles={tracks(() => {})} />, sized(),
    )
    await expect.poll(() => !!withTracks.container.querySelector('button.subtitles'), { timeout: 5000 })
      .toBe(true)

    // no tracks at all: the gear stays, the captions button does not appear
    const without = await render(<MediaPlayer media={createFakeRemoteMedia()} />, sized())
    expect(without.container.querySelector('button.subtitles')).toBeNull()
    expect(without.container.querySelector('button.settings')).not.toBeNull()
  })

  it('opens the whole track menu in one click, off row and all', async () => {
    const screen = await render(
      <MediaPlayer
        media={createFakeRemoteMedia()}
        subtitles={tracks(() => {}, { selectedId: null, offLabel: 'No subtitles' })}
      />,
      sized(),
    )
    await expect.poll(() => !!screen.container.querySelector('button.subtitles'), { timeout: 5000 })
      .toBe(true)
    ;(screen.container.querySelector('button.subtitles') as HTMLElement).click()

    // no back chevron, because there is no page above it to return to
    await expect.poll(() => rowsOf(screen.container), { timeout: 2000 })
      .toEqual(['Subtitles', 'No subtitles✓', 'EnglishNative', 'JapaneseNative'])
    expect(screen.container.querySelector('.track-list .back svg')).toBeNull()
  })

  it('reports the pick back to the source', async () => {
    const picked: (string | null)[] = []
    const screen = await render(
      <MediaPlayer media={createFakeRemoteMedia()} subtitles={tracks((id) => { picked.push(id) })} />,
      sized(),
    )
    await expect.poll(() => !!screen.container.querySelector('button.subtitles'), { timeout: 5000 })
      .toBe(true)
    ;(screen.container.querySelector('button.subtitles') as HTMLElement).click()
    await expect.poll(() => rowsOf(screen.container).length, { timeout: 2000 }).toBeGreaterThan(1)

    const japanese = [...screen.container.querySelectorAll('.track-list .description')]
      .find((row) => row.textContent?.includes('Japanese')) as HTMLElement
    japanese.click()

    await expect.poll(() => picked, { timeout: 2000 }).toEqual(['ja'])
    // a synchronous switch closes on the click, exactly as it did inside the settings menu
    await expect.poll(() => !screen.container.querySelector('.track-list'), { timeout: 2000 }).toBe(true)
  })

  it('says whether subtitles are on, and does not say it early', async () => {
    let settle = () => {}
    const screen = await render(
      <MediaPlayer
        media={createFakeRemoteMedia()}
        subtitles={tracks(() => new Promise<void>((resolve) => { settle = resolve }), { selectedId: null })}
      />,
      sized(),
    )
    await expect.poll(() => !!screen.container.querySelector('.captions-off'), { timeout: 5000 }).toBe(true)
    expect(screen.container.querySelector('.captions')).toBeNull()

    ;(screen.container.querySelector('button.subtitles') as HTMLElement).click()
    await expect.poll(() => rowsOf(screen.container).length, { timeout: 2000 }).toBeGreaterThan(1)
    const english = [...screen.container.querySelectorAll('.track-list .description')]
      .find((row) => row.textContent?.includes('English')) as HTMLElement
    english.click()

    // Mid-switch the store has not moved, so the glyph must not flip: it would be the same lie a
    // tick on the pending row would be.
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(screen.container.querySelector('.captions-off')).not.toBeNull()
    settle()
  })

  it('has the same list in the settings menu, one page further in', async () => {
    const picked: (string | null)[] = []
    const { container } = await render(
      <MediaPlayer
        media={createFakeRemoteMedia()}
        subtitles={tracks((id) => { picked.push(id) })}
        audioTracks={tracks(() => {}, { options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] })}
      />,
      sized(),
    )
    const press = async (selector: string, text = '') => {
      const find = () => [...container.querySelectorAll<HTMLElement>(selector)].find((element) => element.textContent!.startsWith(text))
      await expect.poll(() => !!find(), { timeout: 5000 }).toBe(true)
      find()!.click()
    }
    const page = () => [...container.querySelectorAll('.popover > div')].map((row) => row.textContent)
    const menu = ['Audio', 'Subtitles', 'Playback speed(Default)', 'Keyboard shortcuts']

    await press('button.settings')
    await expect.poll(page).toEqual(menu)
    await press('.popover > div', 'Subtitles')
    await expect.poll(page).toEqual(['Subtitles', 'Disable', 'EnglishNative\u2713', 'JapaneseNative'])

    // its settings are a page of the list, so the way back leads through it
    await press('.subtitle-options-btn')
    await expect.poll(() => !!container.querySelector('.subtitle-settings')).toBe(true)
    await press('.popover .back')
    await expect.poll(() => page().length).toBe(4)
    await press('.popover .back')
    await expect.poll(page).toEqual(menu)

    await press('.popover > div', 'Subtitles')
    await press('.popover .description', 'Japanese')
    expect(picked).toEqual(['ja'])
    await expect.poll(() => container.querySelector('.popover')).toBeNull()
  })

  it('is not in the settings menu either when there is nothing to caption with', async () => {
    const { container } = await render(<MediaPlayer media={createFakeRemoteMedia()} />, sized())
    await expect.poll(() => !!container.querySelector('button.settings'), { timeout: 5000 }).toBe(true)
    ;(container.querySelector('button.settings') as HTMLElement).click()
    await expect.poll(() => [...container.querySelectorAll('.popover > div')].map((row) => row.textContent))
      .toEqual(['Playback speed(Default)', 'Keyboard shortcuts'])
  })
})
