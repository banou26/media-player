import type { SubtitleCue } from '../../../src/lib/engine'
import type { ExternalSubtitleTrack } from '../../../src/lib/react/video-player'
import type { SourceState } from '../../../src/lib/react/source-feature'

import { userEvent } from 'vite-plus/test/browser'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { usePlayer } from '../../../src/lib/react/player'
import { playerAssets } from '../../../src/asset-urls'
import { mouseTo, press, touch } from './cdp-input'
import { createFakeRemoteMedia } from './remote-media.fixture'
import { ink, readSurface } from './subtitle-surface.fixture'

/** "Which line do you hear?": the page that lines late or early subtitles up with the sound by one press. */
const added: Element[] = []
afterEach(() => { for (const element of added.splice(0)) element.remove() })

const sized = (width = 960, height = 540) => {
  const container = document.createElement('div')
  container.style.cssText = `position: fixed; inset: 0 auto auto 0; width: ${width}px; height: ${height}px;`
  document.body.append(container)
  added.push(container)
  return { container }
}

let player: SourceState
const Store = () => {
  player = usePlayer((state) => state)
  return null
}
const offset = () => player.subtitleSettings!.offset

type Line = [start: number, text: string, end?: number]
const clock = (seconds: number) => new Date(seconds * 1000).toISOString().slice(11, 23)
const srt = (lines: Line[]) => lines.map(([start, text, end = start + 2], index) =>
  `${index + 1}\n${clock(start).replace('.', ',')} --> ${clock(end).replace('.', ',')}\n${text}\n`).join('\n')
const ass = (lines: Line[]) => ['[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ...lines.map(([start, text, end = start + 2], index) => `Dialogue: ${index % 2},${clock(start).slice(1, 11)},${clock(end).slice(1, 11)},Default,,0,0,0,,${text}`)].join('\n')

const SCRIPT: Line[] = [
  [2, 'Where is the key?'], [5, 'In the old workshop.'], [10, 'We still have time.'], [15, 'Meet at the bridge.'], [19, 'After dark?'],
  [24, 'Before.'], [28, 'Be careful.'], [33, 'Always.'], [38, 'Did you hear that?'], [42, 'Run.'], [47, 'This way.'], [52, 'Stop.'],
]
const track = (content: string, format: 'srt' | 'ass' = 'srt', id = 'one'): ExternalSubtitleTrack =>
  ({ id, language: 'en', label: `Track ${id}`, format, content })

const click = (root: ParentNode, selector: string, text?: string) => {
  const found = [...root.querySelectorAll<HTMLElement>(selector)].find((element) => !text || element.textContent!.startsWith(text))
  if (!found) throw new Error(`no ${selector} ${text ?? ''}`)
  found.click()
}
const has = (root: ParentNode, selector: string, timeout = 5_000) =>
  expect.poll(() => !!root.querySelector(selector), { timeout }).toBe(true)

const pickTrack = async (root: ParentNode, label: string) => {
  await has(root, 'button.subtitles')
  if (!root.querySelector('.popover')) click(root, 'button.subtitles')
  await has(root, '.track-list')
  click(root, '.track-list > div', label)
  await expect.poll(() => root.querySelector('.popover')).toBeNull()
}
const openSettings = async (root: ParentNode) => {
  click(root, 'button.subtitles')
  await has(root, '.subtitle-options-btn')
  click(root, '.subtitle-options-btn')
  await has(root, '.subtitle-settings')
}
const settingsRows = (root: ParentNode) => [...root.querySelectorAll('.subtitle-settings > div')].map((row) => row.textContent)
const openLines = async (root: ParentNode) => {
  await openSettings(root)
  await expect.poll(() => settingsRows(root), { timeout: 10_000 }).toContain('Which line do you hear?')
  click(root, '.subtitle-settings > div', 'Which line')
  await has(root, '.cue-sync')
}

const rows = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('.cue-sync > div:not(.back)')]
const texts = (root: ParentNode) => rows(root).map((row) => row.querySelector('.line')!.textContent)
const times = (root: ParentNode) => rows(root).map((row) => row.querySelector('.secondary')!.textContent)
const marked = (root: ParentNode) => rows(root).filter((row) => row.ariaCurrent).map((row) => row.querySelector('.line')!.textContent)
const shown = (root: ParentNode) => [...root.querySelectorAll('.subtitle-cue-line')].map((line) => line.textContent)
const middle = (element: Element) => {
  const { left, top, width, height } = element.getBoundingClientRect()
  return [left + width / 2, top + height / 2] as const
}

/** A media in another page, paused at `at`, with `content` for its subtitles. */
const mount = async (tracks: ExternalSubtitleTrack[], at: number, size?: [number, number]) => {
  const media = createFakeRemoteMedia({ duration: 60 })
  const { container: root } = await render(<MediaPlayer media={media} externalSubtitles={tracks}><Store /></MediaPlayer>, sized(...size ?? []))
  await pickTrack(root, tracks[0]!.label)
  media.advanceTo(at)
  return { root, media }
}

describe('the lines the viewer may hear', () => {
  it('are the six nearest the playhead by when they are shown now, in order, with their own times and the nearest marked', async () => {
    const { root, media } = await mount([track(srt(SCRIPT))], 14.2)
    await openLines(root)
    expect(root.querySelector('.cue-sync .back')!.textContent).toBe('Which line do you hear?')
    expect(texts(root)).toEqual(SCRIPT.slice(0, 6).map(([, text]) => text))
    expect(times(root)).toEqual(['0:02', '0:05', '0:10', '0:15', '0:19', '0:24'])
    expect(marked(root)).toEqual(['Meet at the bridge.'])

    // twenty seconds later is where the line of 0:33 is shown now, and it keeps its own time
    player.subtitleSettings!.setOffset(-20)
    media.advanceTo(13.2)
    await userEvent.keyboard('{Escape}')
    click(root, '.subtitle-settings > div', 'Which line')
    await expect.poll(() => marked(root)).toEqual(['Always.'])
    expect(times(root)).toEqual(['0:24', '0:28', '0:33', '0:38', '0:42', '0:47'])
  })

  it('start now once pressed, late or early, at once in a paused picture, on a page that stays open', async () => {
    const { root, media } = await mount([track(srt(SCRIPT))], 14.2)
    expect(shown(root)).toEqual([])
    await openLines(root)
    click(root, '.cue-sync > div', 'We still have time.')
    await expect.poll(() => shown(root)).toEqual(['We still have time.'])
    expect(offset()).toBeCloseTo(4.19, 5)
    expect(marked(root)).toEqual(['We still have time.'])

    click(root, '.cue-sync > div', 'After dark?')
    await expect.poll(() => shown(root)).toEqual(['After dark?'])
    expect(offset()).toBeCloseTo(-4.81, 5)
    expect(rows(root)).toHaveLength(6)
    expect(media.paused).toBe(true)
    await userEvent.keyboard('{Escape}')
    await expect.poll(() => root.querySelector('.offset-readout')?.textContent).toBe('-4.8s')
  })

  it('never add up when pressed again, paused or playing', async () => {
    const { root, media } = await mount([track(srt(SCRIPT))], 14.2)
    await openLines(root)
    for (let time = 0; time < 5; time++) {
      click(root, '.cue-sync > div', 'We still have time.')
      await expect.poll(offset).toBeCloseTo(4.19, 5)
    }
    // by the media's own clock, which the store hears of four times a second
    for (const at of [14.5, 14.8, 15.1]) {
      media.currentTime = at
      click(root, '.cue-sync > div', 'We still have time.')
      await expect.poll(offset).toBeCloseTo(at - 10 - 0.01, 5)
    }
  })

  it('leave a timing that already fits at zero to the eye', async () => {
    const { root } = await mount([track(srt(SCRIPT))], 15)
    await openLines(root)
    click(root, '.cue-sync > div', 'Meet at the bridge.')
    await userEvent.keyboard('{Escape}')
    await expect.poll(() => root.querySelector('.offset-readout')?.textContent).toBe('0.0s')
  })

  it('show in a paused picture whatever the playhead rounds to', async () => {
    const { root, media } = await mount([track(srt([[0.7, 'Now.', 60], [90, 'Later.']]))], 10.1)
    await openLines(root)
    // kept to 10 ms, 9.4 is a hair more than 10.1 less 0.7, and 9.406 becomes 9.41
    for (const at of [10.1, 10.106, 12.3456]) {
      player.subtitleSettings!.setOffset(50)
      await expect.poll(() => shown(root)).toEqual([])
      media.advanceTo(at)
      click(root, '.cue-sync > div', 'Now.')
      await expect.poll(() => shown(root), { message: `at ${at}` }).toEqual(['Now.'])
    }
  })

  it('are the same from a plain and from a styled file, and so is the timing', async () => {
    const plain = SCRIPT.map(([start, text]): Line => [start, start === 10 ? '<i>We still</i>\nhave time.' : text])
    const styled = SCRIPT.map(([start, text]): Line => [start, start === 10 ? '{\\an8\\i1}We still{\\i0}\\Nhave time.' : text])
    const { root } = await mount([track(srt(plain)), track(ass(styled), 'ass', 'two')], 14.2)
    const read = async () => {
      await openLines(root)
      const listed = [texts(root), times(root), marked(root)]
      click(root, '.cue-sync > div', 'We still have time.')
      await expect.poll(() => shown(root)).toEqual(['We still\nhave time.'])
      const result = [listed, offset()]
      click(root, 'button.subtitles')
      return result
    }
    const first = await read()
    await pickTrack(root, 'Track two')
    await expect.poll(offset).toBe(0)
    expect(await read()).toEqual(first)
    expect(first[0]).toEqual([SCRIPT.slice(0, 6).map(([, text]) => text), expect.anything(), ['Meet at the bridge.']])
  })

  it('are one for the same words in several layers or frames, and two for two people talking at once', async () => {
    const { root } = await mount([track(ass([
      [10, 'We still have time.'], [10, '{\\blur4}We still have time.'], [10, 'Hurry!'],
      [15, 'BRIDGE', 15.04], [15.04, '{\\pos(1,1)}BRIDGE', 15.08], [15.08, '{\\pos(2,2)}BRIDGE', 15.12],
      [20, 'We still have time.'],
    ]), 'ass')], 14.2)
    await openLines(root)
    expect(texts(root)).toEqual(['We still have time.', 'Hurry!', 'BRIDGE', 'We still have time.'])
  })

  it('are cut with an ellipsis, on one line and inside the page', async () => {
    const { root } = await mount([track(srt([[10, 'I will be there before the sun goes down,\nand I will bring everything you asked for.'], [15, 'Good.']]))], 14.2)
    await openLines(root)
    const [long, short] = rows(root).map((row) => row.querySelector('.line')!)
    expect(long!.textContent).toBe('I will be there before the sun goes down, and I will bring everything you asked for.')
    expect(getComputedStyle(long!).textOverflow).toBe('ellipsis')
    expect(long!.scrollWidth).toBeGreaterThan(long!.clientWidth)
    expect(long!.getBoundingClientRect().height).toBe(short!.getBoundingClientRect().height)
    const [text, time] = [long!, rows(root)[0]!.querySelector('.secondary')!].map((element) => element.getBoundingClientRect())
    expect(text!.right).toBeLessThan(time!.left)
    expect(time!.right).toBeLessThan(root.querySelector('.cue-sync')!.getBoundingClientRect().right)
  })
})

describe('the rows while the media plays', () => {
  const PAST_THE_HOLD = 2_300
  const play = async (root: ParentNode, media: ReturnType<typeof createFakeRemoteMedia>, to: number, mark: string) => {
    media.advanceTo(to)
    await expect.poll(() => marked(root)).toEqual([mark])
  }

  it('stay until the playhead is at the last of them, and are picked again around it then', async () => {
    const { root, media } = await mount([track(srt(SCRIPT))], 14.2)
    await openLines(root)
    const first = SCRIPT.slice(0, 6).map(([, text]) => text)
    await play(root, media, 16.8, 'Meet at the bridge.')
    await play(root, media, 19.5, 'After dark?')
    expect(texts(root)).toEqual(first)
    media.advanceTo(22)
    await expect.poll(() => texts(root)).toEqual(SCRIPT.slice(2, 8).map(([, text]) => text))
    expect(marked(root)).toEqual(['Before.'])
  })

  it('do not change under a pointer that has just moved or pressed on them', async () => {
    const { root, media } = await mount([track(srt(SCRIPT))], 18)
    await openLines(root)
    const before = texts(root)
    expect(before.at(-1)).toBe('Be careful.')
    media.advanceTo(20.5)
    const at = middle(rows(root)[4]!)
    await mouseTo(...at)
    await play(root, media, 23, 'Before.')
    await mouseTo(at[0] + 3, at[1])
    await press('mousePressed', ...at)
    await play(root, media, 25.9, 'Before.')
    await play(root, media, 26.1, 'Be careful.')
    expect(texts(root)).toEqual(before)
    await press('mouseReleased', ...at)
    await expect.poll(offset).toBeCloseTo(26.1 - 24 - 0.01, 5)
    await play(root, media, 26.4, 'Before.')
    expect(texts(root)).toEqual(before)

    // and catch up once left alone, though nothing else happens in a paused player
    media.advanceTo(29)
    await expect.poll(() => texts(root)[0], { timeout: 5_000 }).not.toBe(before[0])
    expect(marked(root)).toEqual(['Be careful.'])
  })

  it.each<[string, (row: HTMLElement) => unknown]>([
    ['the pointer', (row) => mouseTo(...middle(row))],
    ['the wheel', (row) => row.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))],
    ['the focus', (row) => row.focus()],
  ])('do not change just after %s moved on them', async (_, move) => {
    const { root, media } = await mount([track(srt(SCRIPT))], 18)
    await openLines(root)
    const before = texts(root)
    await move(rows(root)[4]!)
    await play(root, media, 27, 'Be careful.')
    expect(texts(root)).toEqual(before)
    await expect.poll(() => texts(root)[0], { timeout: 5_000 }).not.toBe(before[0])
  })

  it('do not change between a finger coming down on one and its lift, which presses that one', async () => {
    const { root, media } = await mount([track(srt(SCRIPT))], 18)
    await openLines(root)
    const before = texts(root)
    await touch('touchStart', middle(rows(root)[4]!))
    await play(root, media, 27, 'Be careful.')
    expect(texts(root)).toEqual(before)
    await touch('touchEnd')
    await expect.poll(offset).toBeCloseTo(27 - 24 - 0.01, 5)
  })

  it('do not change under a mouse button that stays down, which presses the line it went down on', async () => {
    const { root, media } = await mount([track(srt(SCRIPT))], 18)
    await openLines(root)
    const before = texts(root)
    const at = middle(rows(root)[4]!)
    await mouseTo(...at)
    await press('mousePressed', ...at)
    await play(root, media, 27, 'Be careful.')
    await new Promise((resolve) => setTimeout(resolve, PAST_THE_HOLD))
    media.advanceTo(27.3)
    expect(texts(root)).toEqual(before)
    await press('mouseReleased', ...at)
    await expect.poll(offset).toBeCloseTo(27.3 - 24 - 0.01, 5)
  })

  it('neither change nor scroll under a finger that slides over them', async () => {
    const { root, media } = await mount([track(srt(SCRIPT))], 18, [390, 220])
    await openLines(root)
    const page = root.querySelector('.cue-sync')!
    const before = texts(root)
    const [x, y] = middle(page)
    await touch('touchStart', [x, y])
    await play(root, media, 27, 'Be careful.')
    const until = performance.now() + PAST_THE_HOLD
    // up to where it can no longer scroll
    for (let slid = 20; performance.now() < until; slid += 10) {
      await touch('touchMove', [x, y - slid])
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    media.advanceTo(27.3)
    await expect.poll(() => page.scrollHeight - page.clientHeight - page.scrollTop).toBeLessThan(1)
    expect(texts(root)).toEqual(before)
    await touch('touchEnd')
    await expect.poll(() => texts(root)[0], { timeout: 5_000 }).not.toBe(before[0])
  })

  it('come around the one just pressed in a paused picture too, once left alone', async () => {
    const { root } = await mount([track(srt(SCRIPT))], 14.2)
    await openLines(root)
    click(root, '.cue-sync > div', 'Before.')
    await expect.poll(() => marked(root)).toEqual(['Before.'])
    expect(texts(root).at(-1)).toBe('Before.')
    await expect.poll(() => texts(root).at(-1), { timeout: 5_000 }).not.toBe('Before.')
    expect(marked(root)).toEqual(['Before.'])
  })

  it('follow a seek', async () => {
    const { root, media } = await mount([track(srt(SCRIPT))], 6)
    await openLines(root)
    media.currentTime = 41
    media.dispatchEvent(new Event('seeked'))
    await expect.poll(() => marked(root)).toEqual(['Run.'])
    expect(texts(root)).toEqual(SCRIPT.slice(-6).map(([, text]) => text))
  })

  /** Lines become known as a file is read. */
  const mountKnowing = async (known: Line[], at: number) => {
    const media = createFakeRemoteMedia({ duration: 60 })
    const view = (lines: Line[]) => <MediaPlayer media={media} externalSubtitles={[track(srt(lines))]}><Store /></MediaPlayer>
    const { container: root, rerender } = await render(view(known), sized())
    await pickTrack(root, 'Track one')
    media.advanceTo(at)
    await openLines(root)
    const know = async (lines: Line[]) => {
      await rerender(view(lines))
      await expect.poll(() => player.subtitleCues()).toHaveLength(lines.length)
    }
    return { root, media, know }
  }

  it('fill up as lines become known, and stay where they are for those that come after', async () => {
    const { root, media, know } = await mountKnowing(SCRIPT.slice(0, 3), 5)
    expect(texts(root)).toHaveLength(3)
    await know(SCRIPT.slice(0, 8))
    const six = SCRIPT.slice(0, 6).map(([, text]) => text)
    await expect.poll(() => texts(root)).toEqual(six)
    await play(root, media, 19.2, 'After dark?')
    await know(SCRIPT)
    expect(texts(root)).toEqual(six)
  })

  // as in a file sought back into a part it has not read yet, between two that it has
  it('make room for lines that only become known later between them', async () => {
    const known: Line[] = [[1, 'One.'], [4, 'Four.'], [7, 'Seven.'], [53, 'Fifty-three.'], [56, 'Fifty-six.'], [59, 'Fifty-nine.']]
    const { root, know } = await mountKnowing(known, 29)
    expect(texts(root)).toEqual(known.map(([, text]) => text))
    expect(marked(root)).toEqual(['Seven.'])
    await know([...known.slice(0, 3), [28, 'Twenty-eight.'], [31, 'Thirty-one.'], ...known.slice(3)])
    await expect.poll(() => marked(root)).toEqual(['Twenty-eight.'])
    expect(texts(root)).toEqual(['Four.', 'Seven.', 'Twenty-eight.', 'Thirty-one.', 'Fifty-three.', 'Fifty-six.'])
  })

  it('are those of the new track when another one is turned on meanwhile', async () => {
    const other = SCRIPT.map(([start]): Line => [start, `Autre ${start}`])
    const { root } = await mount([track(srt(SCRIPT)), track(srt(other), 'srt', 'two')], 14.2)
    await openLines(root)
    void player.selectSubtitleTrack('ext:two')
    await expect.poll(() => texts(root)).toEqual(other.slice(0, 6).map(([, text]) => text))
  })

  it('stay in view, the marked one in the middle, in a player too short for all of them', async () => {
    const { root, media } = await mount([track(srt(SCRIPT))], 14.2, [390, 220])
    await openLines(root)
    const seen = () => {
      const [list, row, header] = [root.querySelector('.cue-sync')!, rows(root).find((row) => row.ariaCurrent)!, root.querySelector('.cue-sync .back')!]
        .map((element) => element.getBoundingClientRect())
      return row!.top >= header!.bottom - 1 && row!.bottom <= list!.bottom + 1
    }
    expect(seen()).toBe(true)
    expect(rows(root)[0]!.getBoundingClientRect().top).toBeLessThan(root.querySelector('.cue-sync')!.getBoundingClientRect().top)
    await play(root, media, 21, 'After dark?')
    await expect.poll(seen).toBe(true)
    expect(document.scrollingElement!.scrollTop).toBe(0)
  })
})

describe('the row that opens them', () => {
  it('is there only while the track that is on has lines, below the timing buttons', async () => {
    const { root } = await mount([track(srt(SCRIPT)), track('', 'srt', 'empty')], 14.2)
    await openSettings(root)
    expect(settingsRows(root).slice(0, 3)).toEqual(['Subtitle settings', expect.stringContaining('Timing offset'), 'Which line do you hear?'])
    click(root, 'button.subtitles')
    await pickTrack(root, 'Track empty')
    await openSettings(root)
    expect(settingsRows(root)).not.toContain('Which line do you hear?')
    click(root, 'button.subtitles')
    await pickTrack(root, 'Disable')
    await openSettings(root)
    expect(settingsRows(root)).not.toContain('Which line do you hear?')
  })

  it('is not there for a track the site draws itself', async () => {
    const select = () => {}
    const { container: root } = await render(
      <MediaPlayer media={createFakeRemoteMedia()} subtitles={{ selection: { options: [{ id: 'en', label: 'English' }], selectedId: 'en', select } }} />, sized())
    await has(root, 'button.subtitles')
    await openSettings(root)
    expect(settingsRows(root)).not.toContain('Which line do you hear?')
  })

  // as with a file's own, whose lines become known as it is read, however little else happens in a paused player
  it('appears in the open settings with the first line', async () => {
    const media = createFakeRemoteMedia()
    const selection = { options: [{ id: 'en', label: 'English' }], selectedId: 'en', select: () => {} }
    const { container: root } = await render(<MediaPlayer media={media} subtitles={{ selection }}><Store /></MediaPlayer>, sized())
    await has(root, 'button.subtitles')
    const known: SubtitleCue[] = []
    player.setSourceState({ subtitleCues: () => known })
    await openSettings(root)
    expect(settingsRows(root)).not.toContain('Which line do you hear?')
    known.push({ start: 1, end: 3, text: 'Now.' })
    Object.assign(media, { buffered: { length: 1, start: () => 0, end: () => 30 } }).dispatchEvent(new Event('progress'))
    await expect.poll(() => settingsRows(root)).toContain('Which line do you hear?')
  })

  it('goes with the file, and its page does not open again on the next one', async () => {
    const view = (media: ReturnType<typeof createFakeRemoteMedia>, externalSubtitles?: ExternalSubtitleTrack[]) =>
      <MediaPlayer media={media} externalSubtitles={externalSubtitles}><Store /></MediaPlayer>
    const { container: root, rerender } = await render(view(createFakeRemoteMedia(), [track(srt(SCRIPT))]), sized())
    await pickTrack(root, 'Track one')
    await openLines(root)
    const next = createFakeRemoteMedia()
    await rerender(view(next))
    await expect.poll(() => root.querySelector('button.subtitles')).toBeNull()
    await rerender(view(next, [track(srt(SCRIPT), 'srt', 'two')]))
    await has(root, 'button.subtitles')
    expect(root.querySelector('.popover')).toBeNull()
  })

  it('works from the keyboard, and Escape goes back to it', async () => {
    const { root, media } = await mount([track(srt(SCRIPT))], 14.2)
    await openSettings(root)
    const row = () => [...root.querySelectorAll<HTMLElement>('.subtitle-settings > div')].find((element) => element.textContent!.startsWith('Which line'))!
    row().focus()
    await userEvent.keyboard('{Enter}')
    await has(root, '.cue-sync')
    await userEvent.tab()
    await userEvent.tab()
    expect(document.activeElement).toBe(rows(root)[1])
    await userEvent.keyboard(' ')
    await expect.poll(() => shown(root)).toEqual(['In the old workshop.'])
    expect(media.calls).toEqual([])
    // the focus keeps its place when the rows under it are picked again
    media.currentTime = 41
    media.dispatchEvent(new Event('seeked'))
    await expect.poll(() => texts(root)[0], { timeout: 5_000 }).not.toBe('Where is the key?')
    expect(document.activeElement).toBe(rows(root)[1])
    await userEvent.keyboard('{Escape}')
    await has(root, '.subtitle-settings')
  })
})

const file = async (fixture: string) => {
  const size = Number((await fetch(fixture, { method: 'HEAD' })).headers.get('content-length'))
  if (!size) throw new Error('run `node scripts/fixture.mjs` to generate the test media')
  const read = async (from: number, length: number) =>
    (await fetch(fixture, { headers: { range: `bytes=${from}-${Math.min(from + length, size) - 1}` } })).arrayBuffer()
  return { size, read, ...playerAssets }
}
const inked = (root: ParentNode) => {
  const canvas = root.querySelector('canvas')
  const surface = canvas && readSurface(canvas)
  return !!surface && !!ink(surface)
}

describe('a file\'s own subtitles', () => {
  // one line, from 1 s to 3 s
  it('line up the same way, drawn at once in a paused picture', async () => {
    const { container: root } = await render(<MediaPlayer {...await file('/subtitle-subrip.mkv')}><Store /></MediaPlayer>, sized())
    const video = root.querySelector('video')!
    // read before the seek, since a file is read from the keyframe before where a seek lands
    await expect.poll(() => player.subtitleCues().length, { timeout: 30_000 }).toBe(1)
    video.currentTime = 4.5
    await expect.poll(() => video.seeking).toBe(false)
    await openLines(root)
    expect(inked(root)).toBe(false)
    expect(texts(root)).toEqual(['HHHHHHHH'])
    expect(times(root)).toEqual(['0:01'])

    // the frame of the seek can still be reported after it
    await new Promise((done) => { video.requestVideoFrameCallback(done); setTimeout(done, 500) })
    const frames: number[] = []
    video.requestVideoFrameCallback(() => frames.push(video.currentTime))
    for (let time = 0; time < 3; time++) {
      click(root, '.cue-sync > div', 'HHHHHHHH')
      await expect.poll(() => inked(root), { timeout: 10_000 }).toBe(true)
      expect(offset()).toBeCloseTo(3.49, 5)
    }
    expect(video.paused).toBe(true)
    expect(frames, 'a frame was presented, which would have drawn the line by itself').toEqual([])
  }, 90_000)

  it('have none to hear while the track that is on only draws, and one from elsewhere does', async () => {
    const { container: root } = await render(
      <MediaPlayer {...await file('/languages.mkv')} externalSubtitles={[track(srt(SCRIPT))]}><Store /></MediaPlayer>, sized())
    await expect.poll(() => root.querySelector('video')!.readyState, { timeout: 30_000 }).toBeGreaterThan(2)
    await openSettings(root)
    expect(settingsRows(root)).not.toContain('Which line do you hear?')
    click(root, 'button.subtitles')
    await pickTrack(root, 'Track one')
    await openLines(root)
    expect(texts(root)).toEqual(SCRIPT.slice(0, 6).map(([, text]) => text))
  }, 60_000)
})
