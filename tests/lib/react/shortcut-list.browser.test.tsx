import type { MediaPlayerRemoteOptions } from '../../../src/lib/react/video-player'

import { userEvent } from 'vite-plus/test/browser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { createFakeRemoteMedia } from './remote-media.fixture'

const keydowns: KeyboardEvent[] = []
const record = (event: KeyboardEvent) => { keydowns.push(event) }
const added: Element[] = []
beforeEach(() => { window.addEventListener('keydown', record) })
afterEach(() => {
  vi.useRealTimers()
  window.removeEventListener('keydown', record)
  for (const element of added.splice(0)) element.remove()
})

const mount = async (props: Partial<MediaPlayerRemoteOptions> = {}, media = createFakeRemoteMedia()) => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  added.push(container)
  const player = (more: typeof props) => <MediaPlayer media={media} {...props} {...more} />
  const { container: root, rerender } = await render(player({}), { container })
  await expect.poll(() => !!root.querySelector('button.settings'), { timeout: 5_000 }).toBe(true)
  return { root, media, update: (more: typeof props) => rerender(player(more)) }
}
const outside = (tag: 'button' | 'input') => {
  const element = document.createElement(tag)
  document.body.append(element)
  added.push(element)
  return element
}

/** Real presses, and what the page is left with of the last one once every listener has had it. */
const press = async (keys: string) => {
  keydowns.length = 0
  await userEvent.keyboard(keys)
  expect(keydowns.length, `no keydown for ${keys} reached this window`).toBeGreaterThan(0)
  return keydowns.at(-1)!
}
const list = (root: Element) => [...root.querySelectorAll('.shortcut')].map((row) =>
  [row.firstElementChild!.textContent, ...[...row.querySelectorAll('.key')].map((key) => key.textContent)].join(' '))
const title = (root: Element) => root.querySelector('.popover .back')?.textContent
const counted = (calls: string[], name: string) => calls.filter((call) => call === name).length

const EVERYWHERE = ['Play or pause k Space', 'Mute m', 'Full screen f', 'Skip ← →', 'Volume ↑ ↓']

describe('the shortcut list', () => {
  it('opens from the last row of the settings menu, and leads back there', async () => {
    const { root } = await mount()
    root.querySelector<HTMLElement>('button.settings')!.click()
    const rows = () => [...root.querySelectorAll<HTMLElement>('.popover.menu > div')]
    await expect.poll(() => rows().at(-1)?.textContent).toBe('Keyboard shortcuts')
    // the control for a touch screen, which tests/app/navigation.test.ts has
    expect(rows().at(-1)!.offsetHeight).toBeGreaterThan(0)
    rows().at(-1)!.click()
    await expect.poll(() => list(root)).toEqual(EVERYWHERE)
    root.querySelector<HTMLElement>('.popover .back')!.click()
    await expect.poll(() => rows().at(-1)?.textContent).toBe('Keyboard shortcuts')
  })

  it('names only what works on this media, as it changes under the open list, and leaves the other keys to the page', async () => {
    const media = Object.assign(createFakeRemoteMedia(), { readyState: 0 })
    const { root, update } = await mount({ stepFrame: async () => {} }, media)
    await press('?')
    const still = EVERYWHERE.filter((row) => !row.startsWith('Skip'))
    await expect.poll(() => list(root)).toEqual(still)
    for (const key of ['{ArrowRight}', '>']) expect((await press(key)).defaultPrevented, key).toBe(false)

    media.readyState = 4
    media.dispatchEvent(new Event('durationchange'))
    media.advanceTo(10)
    await expect.poll(() => list(root)).toEqual([...EVERYWHERE, 'One frame < >'])
    expect((await press('>')).defaultPrevented).toBe(true)

    await update({ stepFrame: undefined })
    await expect.poll(() => list(root)).toEqual(EVERYWHERE)
    expect((await press('>')).defaultPrevented).toBe(false)
  })

  it('names the skip in a live stream once there is something to go back to', async () => {
    const media = createFakeRemoteMedia({ duration: Infinity })
    media.currentTime = 1058
    media.seekable = { length: 0, start: () => 0, end: () => 0 }
    const { root } = await mount({}, media)
    await press('?')
    await expect.poll(() => list(root)).toEqual(EVERYWHERE.filter((row) => !row.startsWith('Skip')))
    expect((await press('{ArrowLeft}')).defaultPrevented).toBe(false)

    media.seekable = { length: 1, start: () => 1000, end: () => 1060 }
    media.dispatchEvent(new Event('progress'))
    await expect.poll(() => list(root)).toEqual(EVERYWHERE)
    expect((await press('{ArrowLeft}')).defaultPrevented).toBe(true)
    await expect.poll(() => media.currentTime).toBe(1053)
  })

  it('leaves out the sound on a media that has none to set', async () => {
    const { volume: _, muted: __, ...silent } = createFakeRemoteMedia()
    const { root } = await mount({}, Object.assign(new EventTarget(), silent))
    await press('?')
    await expect.poll(() => list(root)).toEqual(['Play or pause k Space', 'Full screen f', 'Skip ← →'])
    for (const key of ['m', '{ArrowDown}']) expect((await press(key)).defaultPrevented, key).toBe(false)
  })

  it('leaves out playback while there is no media', async () => {
    const { root } = await mount({ media: null })
    await press('?')
    await expect.poll(() => list(root)).toEqual(['Full screen f'])
    expect((await press('k')).defaultPrevented).toBe(false)
  })

  it('is written in the player\'s language, Space too', async () => {
    const { root } = await mount({ language: 'de' })
    await expect.poll(() => root.querySelector('button.play')?.getAttribute('aria-label'), { timeout: 10_000 }).toBe('Wiedergabe')
    await press('?')
    await expect.poll(() => [title(root), list(root)[0]]).toEqual(['Tastenkürzel', 'Wiedergabe/Pause k Leertaste'])
  })
})

describe('the ? key', () => {
  it('opens the list and closes it, and hands the focus back to what had it', async () => {
    const { root, media } = await mount()
    const other = outside('button')
    other.focus()
    expect((await press('?')).defaultPrevented).toBe(true)
    await expect.poll(() => list(root)).toEqual(EVERYWHERE)
    await expect.poll(() => document.activeElement).toBe(root.querySelector('.popover'))

    // every key it names can be tried under it, Space too
    await press('m')
    expect(media.muted).toBe(true)
    await press(' ')
    expect(media.calls).toEqual(['play'])
    expect(list(root)).toEqual(EVERYWHERE)

    await press('?')
    await expect.poll(() => root.querySelector('.popover')).toBeNull()
    expect(document.activeElement).toBe(other)

    // a single Escape as well, though the page has a menu above it
    await press('?')
    await expect.poll(() => list(root)).toEqual(EVERYWHERE)
    await userEvent.keyboard('{Escape}')
    await expect.poll(() => root.querySelector('.popover')).toBeNull()
    expect(document.activeElement).toBe(other)
  })

  it('goes to the list from another page of the menu, and back to the button that opened it', async () => {
    const { root } = await mount()
    root.querySelector<HTMLElement>('button.settings')!.click()
    await expect.poll(() => !!root.querySelector('.popover.menu')).toBe(true)
    await press('?')
    await expect.poll(() => list(root)).toEqual(EVERYWHERE)
    await userEvent.keyboard('{Escape}')
    await expect.poll(() => root.querySelector('.popover')).toBeNull()
    expect(document.activeElement).toBe(root.querySelector('button.settings'))
  })

  it('takes the place of another menu, and goes to the button where the focus came from is gone with it', async () => {
    const { root } = await mount({ externalSubtitles: [{ id: 'en', language: 'en', label: 'English', format: 'srt', content: '' }] })
    await expect.poll(() => !!root.querySelector('button.subtitles')).toBe(true)
    root.querySelector<HTMLElement>('button.subtitles')!.focus()
    await userEvent.keyboard('{Enter}')
    await expect.poll(() => document.activeElement?.className).toContain('subtitle-options-btn')
    await press('?')
    await expect.poll(() => list(root)).toEqual([...EVERYWHERE, 'Cycle subtitles c'])
    await expect.poll(() => root.querySelectorAll('.popover').length).toBe(1)
    await userEvent.keyboard('{Escape}')
    await expect.poll(() => root.querySelector('.popover')).toBeNull()
    expect(document.activeElement).toBe(root.querySelector('button.settings'))
  })

  it('is typed in a field, as every other key is', async () => {
    const { root, media } = await mount()
    const field = outside('input')
    field.focus()
    await press('? fkm<>')
    expect(field.value).toBe('? fkm<>')
    expect(root.querySelector('.popover')).toBeNull()
    expect([media.calls, media.muted]).toEqual([[], false])
  })

  it('stays the page\'s outside a player that keeps to its own keys, and with a modifier', async () => {
    const { root } = await mount({ shortcuts: 'player' })
    outside('button').focus()
    expect((await press('?')).defaultPrevented).toBe(false)
    expect(root.querySelector('.popover')).toBeNull()

    await userEvent.click(root.querySelector('.video')!)
    expect((await press('{Control>}?{/Control}')).defaultPrevented).toBe(false)
    expect(root.querySelector('.popover')).toBeNull()
    // AltGr types it on some layouts, and Windows reports that as Ctrl and Alt
    const typed = new KeyboardEvent('keydown', { key: '?', ctrlKey: true, altKey: true, modifierAltGraph: true, bubbles: true, cancelable: true })
    document.activeElement!.dispatchEvent(typed)
    expect(typed.defaultPrevented).toBe(true)
    await expect.poll(() => list(root)).toEqual(EVERYWHERE)
  })

  it('and the others reach only the player that has the focus, of two on a page', async () => {
    const [one, two] = [await mount({ shortcuts: 'player' }), await mount({ shortcuts: 'player' })]
    await userEvent.click(two.root.querySelector('.video')!)
    await press('?')
    await expect.poll(() => list(two.root)).toEqual(EVERYWHERE)
    await press('{ArrowDown}')
    expect(one.media.volume).toBe(1)
    expect(two.media.volume).toBeLessThan(1)
    expect(one.root.querySelector('.popover')).toBeNull()
  })

  it('brings hidden controls back, which then stay as long as the list has the focus', async () => {
    const { root } = await mount()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // the style asked for, which the computed one fades to
    const hidden = () => root.querySelector<HTMLElement>('.control-bar')!.style.opacity === '0'
    root.querySelector('.video')!.dispatchEvent(new PointerEvent('pointermove', { clientX: 300, clientY: 40, bubbles: true, pointerType: 'mouse' }))
    vi.advanceTimersByTime(3_000)
    await expect.poll(hidden).toBe(true)

    await press('?')
    await expect.poll(hidden).toBe(false)
    vi.advanceTimersByTime(20_000)
    root.querySelector('.video')!.dispatchEvent(new MouseEvent('mouseout', { clientX: -5, clientY: -5, bubbles: true }))
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(hidden(), 'the open list vanished').toBe(false)

    await press('?')
    await expect.poll(() => root.querySelector('.popover')).toBeNull()
    vi.advanceTimersByTime(3_000)
    await expect.poll(hidden).toBe(true)
  })
})

describe('a held key', () => {
  it('toggles once, and keeps the page still meanwhile', async () => {
    const asked: string[] = []
    const { root, media } = await mount({ fullscreen: { active: false, request: () => { asked.push('fullscreen') } } })
    // the last of these comes from the held key, which would scroll the page
    expect((await press('{ >4/}')).defaultPrevented).toBe(true)
    expect(keydowns.map((event) => event.repeat)).toEqual([false, true, true, true])
    expect([counted(media.calls, 'play'), counted(media.calls, 'pause')]).toEqual([1, 0])
    await press('{k>4/}')
    expect([counted(media.calls, 'play'), counted(media.calls, 'pause')]).toEqual([1, 1])
    await press('{m>4/}')
    expect(media.muted).toBe(true)
    await press('{f>4/}')
    expect(asked).toEqual(['fullscreen'])
    await press('{?>4/}')
    await expect.poll(() => list(root)).toEqual(EVERYWHERE)
  })

  it('goes on with the volume, the seek and the frames', async () => {
    const steps: number[] = []
    const { media } = await mount({ stepFrame: async (direction) => { steps.push(direction) } })
    // an element announces each change, which is what the next step starts from
    let volume = 1
    Object.defineProperty(media, 'volume', { get: () => volume, set: (value: number) => { volume = value; media.dispatchEvent(new Event('volumechange')) } })
    await press('{ArrowDown>4/}')
    expect(Math.sqrt(volume)).toBeCloseTo(0.8, 5)

    media.advanceTo(100)
    await press('{ArrowRight>3/}')
    await expect.poll(() => media.currentTime).toBe(115)
    await press('{<>3/}')
    await expect.poll(() => steps).toEqual([-1, -1, -1])
  })
})
