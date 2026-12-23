import type { MediaPlayerRemoteOptions } from '../../../src/lib/react/video-player'
import type { Bookmark, SourceState } from '../../../src/lib/react/source-feature'
import type { FakeRemoteMedia } from './remote-media.fixture'

import { useState } from 'react'
import { userEvent } from 'vite-plus/test/browser'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { usePlayer } from '../../../src/lib/react/player'
import { mediaPlayer } from '../../../src/lib/remote'
import { playerAssets } from '../../../src/asset-urls'
import { click as clickAt, mouseTo, press, tap, touch } from './cdp-input'
import { createFakeRemoteMedia } from './remote-media.fixture'

/** The Chapters page, the moments a viewer saves among them, and their marks on the seek bar. */
const added: Element[] = []
afterEach(() => { for (const element of added.splice(0)) element.remove() })

const sized = () => {
  const container = document.createElement('div')
  container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 960px; height: 540px;'
  document.body.append(container)
  added.push(container)
  return { container }
}

const CHAPTERS = [
  { start: 0, end: 90, title: 'Intro' },
  { start: 90, end: 180, title: 'Opening' },
  { start: 180, end: 700, title: '' },
  { start: 700, end: 1200, title: 'Ending' },
]

let state: SourceState
const Store = () => {
  state = usePlayer((player) => player)
  return null
}

type Options = Partial<MediaPlayerRemoteOptions> & { media?: FakeRemoteMedia }

/** An app that keeps the moments, as `kept` when it is given and not at all without. */
const mount = async ({ kept, ...options }: Options & { kept?: Bookmark[] }) => {
  const media = options.media ?? createFakeRemoteMedia({ duration: 1200 })
  const reports = vi.fn<(bookmarks: Bookmark[]) => void>()
  const App = (changed: Options & { kept?: Bookmark[] }) => {
    const [bookmarks, setBookmarks] = useState(changed.kept ?? kept)
    return (
      <MediaPlayer
        media={media}
        {...kept ? { bookmarks: changed.kept ?? bookmarks, onBookmarksChange: (next: Bookmark[]) => { reports(next); setBookmarks(next) } } : {}}
        {...options}
        {...changed}
      >
        <Store />
      </MediaPlayer>
    )
  }
  const { container: root, rerender } = await render(<App />, sized())
  await expect.poll(() => !!root.querySelector('button.settings')).toBe(true)
  return { root, media, reports, change: (changed: Options & { kept?: Bookmark[] }) => rerender(<App {...changed} />) }
}

const all = (root: ParentNode, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)]
const named = (root: ParentNode, selector: string, text: string) => {
  const found = all(root, selector).find((element) => (element.ariaLabel ?? element.textContent)!.startsWith(text))
  if (!found) throw new Error(`no ${selector} ${text}`)
  return found
}
const menu = (root: ParentNode) => all(root, '.popover.menu > div').map((row) => row.textContent)
const openMenu = async (root: ParentNode) => {
  root.querySelector<HTMLElement>('button.settings')!.click()
  await expect.poll(() => menu(root).length).toBeGreaterThan(0)
}
const openChapters = async (root: ParentNode) => {
  await openMenu(root)
  named(root, '.popover.menu > div', 'Chapters').click()
  await expect.poll(() => !!root.querySelector('.popover.chapters')).toBe(true)
}
const rows = (root: ParentNode) => all(root, '.chapters > div:not(.back)').map((row) => row.textContent)
const current = (root: ParentNode) => all(root, '.chapters [aria-current]').map((row) => row.textContent)
const moment = (root: ParentNode, name: string) => named(root, '.chapters .moment', name)
const button = (root: ParentNode, name: string, which: 'Rename' | 'Remove') => named(moment(root, name), 'button', which)
const field = (root: ParentNode) => root.querySelector<HTMLInputElement>('.chapters input')
const typing = (root: ParentNode) => expect.poll(() => !!field(root) && document.activeElement === field(root)).toBe(true)

const quality = { selection: { options: [{ id: '1', label: '1080p' }, { id: '2', label: '720p' }], selectedId: '1', select: () => {} } }
const LIVE = {
  duration: Number.POSITIVE_INFINITY, currentTime: 1050,
  seekable: { length: 1, start: () => 1000, end: () => 1060 }, buffered: { length: 1, start: () => 1000, end: () => 1060 },
}
const live = () => Object.assign(createFakeRemoteMedia(), LIVE)

describe('the Chapters row', () => {
  it('stands between Quality and Playback speed', async () => {
    const { root } = await mount({ chapters: CHAPTERS, quality, autoplayNext: true })
    await openMenu(root)
    expect(menu(root).slice(1, 4)).toEqual(['Quality1080p', 'Chapters', 'Playback speed(Default)'])
  })

  it.each<[string, Parameters<typeof mount>[0], boolean]>([
    ['chapters', { chapters: CHAPTERS }, true],
    ['a host that keeps moments', { kept: [] }, true],
    ['moments the viewer can only look at', { bookmarks: [{ time: 5 }] }, true],
    ['neither', {}, false],
    ['an empty list the viewer cannot add to', { bookmarks: [] }, false],
    ['a live stream', { media: live(), chapters: CHAPTERS, kept: [{ time: 1030 }] }, false],
  ])('for %s', async (_, options, there) => {
    const { root } = await mount(options)
    await openMenu(root)
    expect(menu(root).includes('Chapters')).toBe(there)
    expect(all(root, '.saved-moment')).toHaveLength(options.bookmarks?.length ?? 0)
  })
})

describe('the Chapters page', () => {
  it('lists chapters and saved moments by time, numbers those without a name and marks the one that plays', async () => {
    const { root, media } = await mount({ chapters: CHAPTERS, kept: [{ time: 3601 / 4, title: 'The bridge' }, { time: 90 }, { time: 12.5 }] })
    await openChapters(root)
    expect(rows(root)).toEqual([
      'Intro0:00', 'Saved moment0:12', 'Opening1:30', 'Saved moment1:30', 'Chapter 33:00', 'Ending11:40', 'The bridge15:00', 'Save this moment',
    ])
    expect(current(root)).toEqual(['Intro0:00'])
    media.advanceTo(200)
    await expect.poll(() => current(root)).toEqual(['Chapter 33:00'])
    expect(all(root, '.moment svg.lucide-bookmark')).toHaveLength(3)
  })

  it('jumps to a pressed row through the seek that prepares its data when there is one, and stays open', async () => {
    const { root, media } = await mount({ chapters: CHAPTERS, kept: [{ time: 612.345 }] })
    await openChapters(root)
    const requestSeek = vi.fn()
    state.setSourceState({ requestSeek })
    await expect.poll(() => state.requestSeek).toBe(requestSeek)
    named(root, '.chapters > div', 'Ending').click()
    named(moment(root, 'Saved moment'), '.jump', 'Saved').click()
    expect(requestSeek.mock.calls.map(([time]) => time)).toEqual([700, 612.345])
    expect(media.currentTime).toBe(0)

    state.setSourceState({ requestSeek: undefined })
    await expect.poll(() => state.requestSeek).toBeUndefined()
    named(root, '.chapters > div', 'Opening').click()
    expect(media.currentTime).toBe(90)
    await expect.poll(() => current(root)).toEqual(['Opening1:30'])
  })

  it('opens at the chapter that plays, however far down the list that is', async () => {
    const chapters = Array.from({ length: 40 }, (_, index) => ({ start: index * 30, end: index * 30 + 30, title: `Scene ${index + 1}` }))
    const media = createFakeRemoteMedia({ duration: 1200 })
    media.currentTime = 905
    const { root } = await mount({ media, chapters, kept: [] })
    await openChapters(root)
    const [page, row, footer] = ['.chapters', '[aria-current]', '.track-footer-action'].map((selector) => root.querySelector(selector)!.getBoundingClientRect())
    expect(current(root)).toEqual(['Scene 3115:00'])
    expect(row!.top).toBeGreaterThan(page!.top)
    expect(row!.bottom).toBeLessThan(footer!.top)
  })

  it('wraps a long name inside the page, with the buttons beside it', async () => {
    const { root } = await mount({ chapters: [{ start: 0, end: 9, title: 'M'.repeat(90) }], kept: [{ time: 7, title: 'W'.repeat(90) }] })
    await openChapters(root)
    const page = root.querySelector('.chapters')!
    expect(page.scrollWidth).toBe(page.clientWidth)
    expect(button(root, 'WWW', 'Remove').getBoundingClientRect().right).toBeLessThanOrEqual(page.getBoundingClientRect().right)
  })
})

describe('a saved moment', () => {
  it('is no longer on offer once the stream turns out to be live, though the page is open', async () => {
    const { root, media } = await mount({ media: createFakeRemoteMedia({ duration: Number.NaN }), kept: [{ time: 5 }] })
    await openChapters(root)
    expect(rows(root)).toEqual(['Saved moment0:05', 'Save this moment'])
    Object.assign(media, LIVE).dispatchEvent(new Event('durationchange'))
    await expect.poll(() => state.isLive).toBe(true)
    await expect.poll(() => rows(root)).toEqual([])
  })

  it('is added at the playhead, once a second, in a list the host gets whole and by time', async () => {
    const { root, media, reports } = await mount({ chapters: CHAPTERS, kept: [{ time: 100, title: 'Late' }, { time: 7 }] })
    await openChapters(root)
    media.currentTime = 42.75
    named(root, '.track-footer-action', 'Save this moment').click()
    await expect.poll(() => rows(root)).toContain('Saved moment0:42')
    expect(reports.mock.lastCall).toEqual([[{ time: 7 }, { time: 42.75 }, { time: 100, title: 'Late' }]])
    media.currentTime = 42.01
    named(root, '.track-footer-action', 'Save this moment').click()
    named(root, '.track-footer-action', 'Save this moment').click()
    expect(reports).toHaveBeenCalledTimes(1)
    media.currentTime = 43
    named(root, '.track-footer-action', 'Save this moment').click()
    await expect.poll(() => reports.mock.lastCall?.[0].map(({ time }) => time)).toEqual([7, 42.75, 43, 100])
  })

  it('is the host\'s alone: a host that takes no notice sees nothing change', async () => {
    const onBookmarksChange = vi.fn()
    const { root } = await mount({ bookmarks: [{ time: 7, title: 'Kept' }], onBookmarksChange })
    await openChapters(root)
    button(root, 'Kept', 'Remove').click()
    expect(onBookmarksChange).toHaveBeenCalledWith([])
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(rows(root)).toEqual(['Kept0:07', 'Save this moment'])
  })

  // the app around an embedded player is in another page, and its answer comes after the next press
  it('keeps the change before it when the host has not answered that one yet', async () => {
    const media = createFakeRemoteMedia({ duration: 1200 })
    media.currentTime = 100
    const onBookmarksChange = vi.fn()
    const { root } = await mount({ media, bookmarks: [{ time: 7 }, { time: 30, title: 'Two' }], onBookmarksChange })
    await openChapters(root)
    button(root, 'Saved moment', 'Rename').click()
    await userEvent.keyboard('The bridge')
    await clickAt(...middle(named(root, '.track-footer-action', 'Save this moment')))
    button(root, 'Two', 'Remove').click()
    expect(onBookmarksChange.mock.calls).toEqual([
      [[{ time: 7, title: 'The bridge' }, { time: 30, title: 'Two' }]],
      [[{ time: 7, title: 'The bridge' }, { time: 30, title: 'Two' }, { time: 100 }]],
      [[{ time: 7, title: 'The bridge' }, { time: 100 }]],
    ])
  })

  it('can only be looked at and gone to without a host that keeps it', async () => {
    const { root, media } = await mount({ chapters: CHAPTERS.slice(0, 1), bookmarks: [{ time: 30, title: 'Shared' }] })
    await openChapters(root)
    expect(rows(root)).toEqual(['Intro0:00', 'Shared0:30'])
    const [chapter, shared] = all(root, '.chapters .secondary').map((time) => time.getBoundingClientRect().right)
    expect(shared).toBe(chapter)
    expect(all(root, '.chapters button')).toEqual([])
    expect(all(root, '.saved-moment')).toHaveLength(1)
    named(root, '.jump', 'Shared').click()
    expect(media.currentTime).toBe(30)
  })

  it('is renamed in its place by Enter or by leaving the field, and has its old name back after Escape', async () => {
    const { root, reports } = await mount({ kept: [{ time: 7, title: 'One' }, { time: 30 }] })
    await openChapters(root)
    button(root, 'One', 'Rename').click()
    await typing(root)
    // the old name is selected, so typing replaces it
    await userEvent.keyboard('  The bridge {Enter}')
    await expect.poll(() => rows(root)).toEqual(['The bridge0:07', 'Saved moment0:30', 'Save this moment'])
    expect(reports.mock.lastCall).toEqual([[{ time: 7, title: 'The bridge' }, { time: 30 }]])

    button(root, 'The bridge', 'Rename').click()
    await userEvent.keyboard('Nope{Escape}')
    await expect.poll(() => field(root)).toBeNull()
    expect(rows(root)[0]).toBe('The bridge0:07')
    expect(reports).toHaveBeenCalledTimes(1)

    button(root, 'Saved moment', 'Rename').click()
    await expect.poll(() => field(root)?.placeholder).toBe('Saved moment')
    expect(field(root)!.value).toBe('')
    await userEvent.keyboard('Key')
    await clickAt(...middle(named(root, '.chapters > div', 'Chapters')))
    await expect.poll(() => menu(root)).toContain('Chapters')
    expect(reports.mock.lastCall).toEqual([[{ time: 7, title: 'The bridge' }, { time: 30, title: 'Key' }]])

    named(root, '.popover.menu > div', 'Chapters').click()
    await expect.poll(() => rows(root)[1]).toBe('Key0:30')
    button(root, 'Key', 'Rename').click()
    await userEvent.keyboard('{Backspace}{Enter}')
    await expect.poll(() => rows(root)[1]).toBe('Saved moment0:30')
    expect(reports.mock.lastCall![0][1]!.title).toBeUndefined()
  })

  it('keeps a name being typed when a press on the picture closes the menu', async () => {
    const { root, reports } = await mount({ kept: [{ time: 7 }] })
    await openChapters(root)
    button(root, 'Saved moment', 'Rename').click()
    await userEvent.keyboard('The bridge')
    await clickAt(200, 200)
    await expect.poll(() => root.querySelector('.popover')).toBeNull()
    expect(reports.mock.lastCall).toEqual([[{ time: 7, title: 'The bridge' }]])
  })

  it('leaves the Enter and the Escape of an input method to it', async () => {
    const { root, reports } = await mount({ kept: [{ time: 7 }] })
    await openChapters(root)
    button(root, 'Saved moment', 'Rename').click()
    await typing(root)
    // Safari ends the composition before the key that does it
    for (const isComposing of [true, false]) for (const key of ['Enter', 'Escape']) {
      field(root)!.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode: 229, isComposing, bubbles: true, cancelable: true }))
      expect(document.activeElement, `${key}, composing: ${isComposing}`).toBe(field(root))
    }
    expect(reports).not.toHaveBeenCalled()
  })

  it('goes at one press, the others staying as they are', async () => {
    const { root, reports } = await mount({ kept: [{ time: 7, title: 'One' }, { time: 7, title: 'Same second' }, { time: 30 }] })
    await openChapters(root)
    button(root, 'Same second', 'Remove').click()
    await expect.poll(() => rows(root)).toEqual(['One0:07', 'Saved moment0:30', 'Save this moment'])
    expect(reports.mock.calls).toEqual([[[{ time: 7, title: 'One' }, { time: 30 }]]])
  })

  // the list closes up over the row that goes, which puts another row under the second press
  it.each([['One', 'Two'], ['Two', 'One']])('goes alone at two quick presses: %s', async (name, other) => {
    const { root, reports } = await mount({ kept: [{ time: 7, title: 'One' }, { time: 30, title: 'Two' }] })
    await openChapters(root)
    const at = middle(button(root, name, 'Remove'))
    // each counted as the first, as WebKit counts taps
    await clickAt(...at)
    await clickAt(...at)
    await expect.poll(() => rows(root)).toEqual([expect.stringContaining(other), 'Save this moment'])
    expect(reports).toHaveBeenCalledTimes(1)
    await expect.poll(() => {
      all(root, '.moment button').at(-1)?.click()
      return rows(root)
    }).toEqual(['Save this moment'])
  })

  it('past the end of this file is listed without a place to go to or on the bar, and can still be removed', async () => {
    const { root, media, reports } = await mount({ kept: [{ time: 30 }, { time: 1300, title: 'Longer cut' }] })
    await openChapters(root)
    expect(rows(root)).toEqual(['Saved moment0:30', 'Longer cut21:40', 'Save this moment'])
    const jump = named(moment(root, 'Longer cut'), '.jump', 'Longer cut')
    expect(jump.ariaDisabled).toBe('true')
    jump.click()
    expect(media.currentTime).toBe(0)
    expect(all(root, '.saved-moment')).toHaveLength(1)
    button(root, 'Longer cut', 'Remove').click()
    expect(reports.mock.lastCall).toEqual([[{ time: 30 }]])
  })

  it('belongs to its own file when the player goes to another one', async () => {
    const { root, change, reports } = await mount({ chapters: CHAPTERS, kept: [{ time: 7, title: 'Of the first' }] })
    await openChapters(root)
    const media = createFakeRemoteMedia({ duration: 300 })
    const [second, third] = [vi.fn(), vi.fn()]
    const next = { media, chapters: [{ start: 0, end: 300, title: 'Whole' }], bookmarks: [{ time: 30, title: 'Of the second' }] }
    await change({ ...next, onBookmarksChange: second })
    await expect.poll(() => rows(root)).toEqual(['Whole0:00', 'Of the second0:30', 'Save this moment'])
    media.currentTime = 45
    named(root, '.track-footer-action', 'Save this moment').click()
    expect(second.mock.calls).toEqual([[[{ time: 30, title: 'Of the second' }, { time: 45 }]]])
    expect(reports).not.toHaveBeenCalled()
    // an app's inline callback is another one at each render
    await change({ ...next, onBookmarksChange: third })
    media.currentTime = 50
    named(root, '.track-footer-action', 'Save this moment').click()
    expect(third).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
  })
})

const middle = (element: Element) => {
  const { left, top, width, height } = element.getBoundingClientRect()
  return [left + width / 2, top + height / 2] as const
}

describe('from the keyboard', () => {
  const tabTo = async (find: () => Element | null | undefined, shift = false) => {
    for (let step = 0; step < 40 && document.activeElement !== find(); step++) await userEvent.tab({ shift })
    expect(document.activeElement).toBe(find())
  }

  it('the page opens, a moment is saved, named, gone to and removed, and none of it reaches the player\'s shortcuts', async () => {
    const request = vi.fn()
    const { root, media, reports } = await mount({ chapters: CHAPTERS, kept: [], fullscreen: { active: false, request } })
    media.currentTime = 100
    await tabTo(() => root.querySelector('button.settings'))
    await userEvent.keyboard('{Enter}')
    await tabTo(() => all(root, '.popover.menu > div').find((row) => row.textContent === 'Chapters'))
    await userEvent.keyboard('{Enter}')
    await tabTo(() => root.querySelector('.track-footer-action'))
    await userEvent.keyboard(' ')
    await expect.poll(() => rows(root)).toContain('Saved moment1:40')

    await tabTo(() => button(root, 'Saved moment', 'Rename'), true)
    await userEvent.keyboard('{Enter}')
    await typing(root)
    await userEvent.keyboard('f km <> q')
    expect(field(root)!.value).toBe('f km <> q')
    await userEvent.keyboard('{Enter}')
    await expect.poll(() => document.activeElement).toBe(button(root, 'f km', 'Rename'))
    await userEvent.keyboard('{Enter}')
    await userEvent.keyboard('x{Escape}')
    await expect.poll(() => document.activeElement).toBe(button(root, 'f km', 'Rename'))

    media.currentTime = 5
    await tabTo(() => named(moment(root, 'f km'), '.jump', 'f km'), true)
    await userEvent.keyboard('{Enter}')
    expect(media.currentTime).toBe(100)
    await tabTo(() => button(root, 'f km', 'Remove'))
    await userEvent.keyboard('{Enter}')
    await expect.poll(() => rows(root)).not.toContain('f km <> q1:40')
    expect(document.activeElement).toBe(root.querySelector('.track-footer-action'))
    expect(reports.mock.calls.map(([list]) => list)).toEqual([[{ time: 100 }], [{ time: 100, title: 'f km <> q' }], []])

    await userEvent.keyboard('{Escape}')
    await expect.poll(() => menu(root)).toContain('Chapters')
    expect(request).not.toHaveBeenCalled()
    expect(media.calls).toEqual([])
    expect([media.muted, media.volume]).toEqual([false, 1])
    // the control: the same key outside the field does
    await userEvent.keyboard('f')
    expect(request).toHaveBeenCalledTimes(1)
  })
})

describe('on the seek bar', () => {
  const KEPT = [{ time: 300, title: 'The bridge' }, { time: 900 }]
  const onBar = (root: ParentNode, time: number, off = 0) => {
    const { left, width, top, height } = root.querySelector('.progress-bar .padding')!.getBoundingClientRect()
    return [left + width * time / 1200 + off, top + height / 2] as const
  }
  const pill = (root: ParentNode) => root.querySelector('.cursor-time')?.textContent

  it('moments are marks of their own that split nothing and take no pointer', async () => {
    const { root } = await mount({ kept: KEPT })
    const bar = root.querySelector('.progress-bar')!
    const { left, width } = bar.getBoundingClientRect()
    const marks = all(root, '.progress-bar .saved-moment').map((mark) => {
      const box = mark.getBoundingClientRect()
      return (box.left + box.width / 2 - left) / width * 1200
    })
    expect(marks[0]).toBeCloseTo(300, 0)
    expect(marks[1]).toBeCloseTo(900, 0)
    expect(bar.classList.contains('segmented')).toBe(false)
    expect(all(root, '.track')).toHaveLength(1)
    expect(document.elementFromPoint(...middle(root.querySelector('.saved-moment')!))).toBe(root.querySelector('.padding'))
    // the part below the bar, which a finger's hit strip does not cover
    expect(getComputedStyle(root.querySelector('.saved-moment')!).pointerEvents).toBe('none')
  })

  it('name themselves to a pointer close by, at their own time, and leave the rest to the chapters', async () => {
    const { root } = await mount({ chapters: CHAPTERS, kept: KEPT })
    await mouseTo(...onBar(root, 300, 6))
    await expect.poll(() => pill(root)).toBe('5:00The bridge')
    await mouseTo(...onBar(root, 900, -6))
    await expect.poll(() => pill(root)).toBe('15:00Saved moment')
    await mouseTo(...onBar(root, 900, -20))
    await expect.poll(() => pill(root)).toMatch(/^14:3\dEnding$/)
    await touch('touchStart', onBar(root, 300, 6))
    await expect.poll(() => pill(root)).toBe('5:00The bridge')
    await touch('touchEnd')
  })

  it('catch a click close by exactly, and neither one further off nor a drag', async () => {
    const { root, media } = await mount({ kept: [{ time: 300.123 }] })
    for (const pressAt of [clickAt, tap]) {
      media.currentTime = 0
      await pressAt(...onBar(root, 300.123, 6))
      await expect.poll(() => media.currentTime).toBe(300.123)
      media.dispatchEvent(new Event('seeked'))
    }

    await clickAt(...onBar(root, 300, 20))
    await expect.poll(() => media.currentTime).toBeGreaterThan(310)
    expect(media.currentTime).toBeLessThan(340)

    // a drag ends where it is let go, the mark under it or not
    await press('mousePressed', ...onBar(root, 600))
    await mouseTo(...onBar(root, 400))
    await mouseTo(...onBar(root, 300, 4))
    await expect.poll(() => pill(root)).toMatch(/^5:0[4-6]$/)
    await press('mouseReleased', ...onBar(root, 300, 4))
    await expect.poll(() => media.currentTime).toBeCloseTo(300 + 4 / root.querySelector('.padding')!.getBoundingClientRect().width * 1200, 0)
    expect(media.currentTime).not.toBe(300.123)
  })

  it('bring no skip offer, and go to no embedder as chapters', async () => {
    const { port1, port2 } = new MessageChannel()
    const { root, media } = await mount({
      chapters: [{ start: 0, end: 1200, title: 'Episode' }], kept: [{ time: 100, title: 'Opening' }, { time: 200, title: 'Ending' }], expose: { transport: port1 },
    })
    const mirror = mediaPlayer(port2)
    try {
      await mirror.ready
      await expect.poll(() => mirror.chapters).toEqual([{ start: 0, end: 1200, title: 'Episode' }])
      media.advanceTo(100.5)
      await expect.poll(() => root.querySelector('.time')!.textContent).toBe('1:40 / 20:00')
      expect(root.querySelector('.skip-chapter')).toBeNull()
    } finally {
      mirror.destroy()
    }
  })
})

describe('a file', () => {
  const file = async (fixture: string) => {
    const size = Number((await fetch(fixture, { method: 'HEAD' })).headers.get('content-length'))
    if (!size) throw new Error('run `node scripts/fixture.mjs` to generate the test media')
    const read = async (from: number, length: number) =>
      (await fetch(fixture, { headers: { range: `bytes=${from}-${Math.min(from + length, size) - 1}` } })).arrayBuffer()
    return { size, read, ...playerAssets }
  }

  // Matroska keeps a chapter's start in nanoseconds, and Chromium a media's time in microseconds, cut off
  it('has the chapter just pressed marked, wherever between two microseconds that starts', async () => {
    const start = 313 * 1001 / 24000
    const chapters = [{ start: 0, end: start, title: 'Opening' }, { start, end: 60, title: 'Part A' }]
    const { container: root } = await render(<MediaPlayer {...await file('/normalizer-aac.mkv')} chapters={chapters}><Store /></MediaPlayer>, sized())
    await expect.poll(() => state.ready, { timeout: 30_000 }).toBe(true)
    await openChapters(root)
    named(root, '.chapters > div', 'Part A').click()
    const video = root.querySelector('video')!
    await expect.poll(() => video.currentTime > 13 && !video.seeking && state.seekingTo === undefined, { timeout: 10_000 }).toBe(true)
    expect(video.currentTime, 'the media kept the start whole').toBeLessThan(start)
    await expect.poll(() => current(root)).toEqual(['Part A0:13'])
  }, 60_000)

  it('opened after another no longer lists the chapters of the one before, even while it is still opening', async () => {
    const { container: root, rerender } = await render(<MediaPlayer {...await file('/chapters.mkv')} />, sized())
    await expect.poll(() => all(root, '.progress-bar.segmented').length, { timeout: 30_000 }).toBe(1)
    await openChapters(root)
    expect(rows(root)).toEqual(['Intro0:00', 'The Middle Bit0:04', 'Outro0:12'])
    // a file that never answers
    await rerender(<MediaPlayer {...await file('/test-video.mp4')} read={() => new Promise<never>(() => {})} />)
    await expect.poll(() => rows(root)).toEqual([])
    expect(all(root, '.progress-bar.segmented')).toEqual([])
    root.querySelector<HTMLElement>('.chapters .back')!.click()
    await expect.poll(() => menu(root).length).toBeGreaterThan(0)
    expect(menu(root)).not.toContain('Chapters')
  }, 60_000)
})
