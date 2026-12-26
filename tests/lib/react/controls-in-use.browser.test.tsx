import type { MediaPlayerRemoteOptions } from '../../../src/lib'
import type { DelegatedTracks } from '../../../src/lib/react/media'

import createCache from '@emotion/cache'
import { CacheProvider } from '@emotion/react'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { cdp, page, userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'
import { click, dragTo, mouseTo, press, tap, touch } from './cdp-input'
import { pass, stopTime } from './pass-time'
import { createFakeRemoteMedia } from './remote-media.fixture'

// real fingers, mice and keys, at coordinates of this viewport
const added: Element[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const element of added.splice(0)) element.remove()
  vi.restoreAllMocks()
})
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** Lets time go by until the controls have hidden, since the page can hear late of what the mouse or a finger did. */
const untilHidden = (shown: () => boolean) => expect.poll(async () => { await pass(3_000); return shown() }).toBe(false)
const box = (width = 960, height = 540) => {
  const container = document.createElement('div')
  container.style.cssText = `position: fixed; top: 0; left: 0; width: ${width}px; height: ${height}px; z-index: 1;`
  document.body.append(container)
  added.push(container)
  return container
}
const centre = (element: Element) => {
  const { left, top, width, height } = element.getBoundingClientRect()
  return [left + width / 2, top + height / 2] as const
}
const tracks = (): DelegatedTracks => ({
  selection: { options: [{ id: 'en', label: 'English' }, { id: 'fr', label: 'French' }], selectedId: 'en', select: () => {} },
})
/** Says when its sound changes, as an element does: in a task of its own. */
const sounding = (duration?: number) => {
  const media = createFakeRemoteMedia({ duration })
  let volume = 1
  let muted = false
  const say = () => { setTimeout(() => media.dispatchEvent(new Event('volumechange'))) }
  Object.defineProperty(media, 'volume', { get: () => volume, set: (next: number) => { volume = next; say() } })
  Object.defineProperty(media, 'muted', { get: () => muted, set: (next: boolean) => { muted = next; say() } })
  return media
}
const mount = async (
  { duration, ...props }: { duration?: number } & Omit<MediaPlayerRemoteOptions, 'media'> = {},
  container = box(),
) => {
  const media = sounding(duration)
  await render(<MediaPlayer media={media} subtitles={tracks()} {...props} />, { container })
  await expect.poll(() => !!container.querySelector('button.subtitles')).toBe(true)
  const one = (selector: string) => container.querySelector<HTMLElement>(selector)!
  return { container, media, one, shown: () => getComputedStyle(one('.control-bar')).opacity === '1' }
}

describe('the controls while they are in use', () => {
  it('stay under a finger that drags the seek bar', async () => {
    const { one, shown } = await mount()
    stopTime()
    await tap(300, 100)
    await expect.poll(shown).toBe(false)
    await tap(300, 100)
    await expect.poll(shown).toBe(true)
    const [, y] = centre(one('.progress-bar .padding'))
    await touch('touchStart', [200, y])
    for (let x = 200; x < 620; x += 10) {
      await touch('touchMove', [x, y])
      await vi.advanceTimersByTimeAsync(100)
    }
    await pass(0)
    expect(shown()).toBe(true)
    await touch('touchEnd')
    await pass(2_000)
    expect(shown(), 'gone as soon as the finger was').toBe(true)
    await untilHidden(shown)
  }, 60_000)

  it('stay for a while after every tap on a button, also on the same one', async () => {
    const { one, shown } = await mount()
    stopTime()
    for (let tapped = 0; tapped < 3; tapped++) {
      await tap(...centre(one('button.sound')))
      await pass(2_300)
      expect(shown(), `after ${tapped + 1} taps`).toBe(true)
    }
    await untilHidden(shown)
  }, 60_000)

  const externalSubtitles = [
    { id: 'one', language: 'en', label: 'One', format: 'srt' as const, content: '1\n00:00:01,000 --> 00:01:00,000\nA line to tap\n' },
  ]
  it('go and come back with a tap on the lines of a subtitle, as with one beside them', async () => {
    const { container, media, one, shown } = await mount({ externalSubtitles })
    await userEvent.click(one('button.subtitles'))
    await userEvent.click([...container.querySelectorAll('.track-list > div')].find((row) => row.textContent!.startsWith('One'))!)
    media.advanceTo(5)
    await expect.poll(() => !!one('.subtitle-cue-line')).toBe(true)
    const before = shown()
    await tap(...centre(one('.subtitle-cue-line')))
    await expect.poll(shown).toBe(!before)
    await tap(...centre(one('.subtitle-cue-line')))
    await expect.poll(shown).toBe(before)
    expect(media.calls).toEqual([])
  })

  it('come back when Tab reaches one', async () => {
    const { container, one, shown } = await mount()
    stopTime()
    await mouseTo(300, 100)
    await untilHidden(shown)
    while (!one('.control-bar').contains(document.activeElement)) await userEvent.tab()
    await expect.poll(shown).toBe(true)
    expect(container.contains(document.activeElement)).toBe(true)
  }, 60_000)

  it('show which of them has the keyboard', async () => {
    const { one } = await mount({ episodeNavigation: { next: { request: () => {} } } })
    one('.progress-bar .padding').focus()
    const plain: string[] = []
    let seen = 0
    for (; one('.control-bar').contains(document.activeElement); seen++) {
      const { outlineStyle, outlineWidth } = getComputedStyle(document.activeElement!)
      if (outlineStyle !== 'solid' || parseFloat(outlineWidth) < 2) plain.push(document.activeElement!.className)
      await userEvent.tab()
    }
    expect(seen).toBeGreaterThan(6)
    expect(plain).toEqual([])
  })

  it('leave the keyboard on a button of the app as they hide, and come back when it moves on', async () => {
    const pressed = vi.fn()
    const { one, shown } = await mount({
      overlay: ['Back', 'Queue'].map((name) => <button key={name} id={name} style={{ pointerEvents: 'auto' }} onClick={pressed}>{name}</button>),
    })
    const opacity = () => getComputedStyle(one('#Queue').parentElement!).opacity
    stopTime()
    one('.progress-bar .padding').focus()
    await userEvent.tab({ shift: true })
    expect(document.activeElement).toBe(one('#Queue'))
    await untilHidden(shown)
    await expect.poll(opacity).toBe('0')
    await userEvent.keyboard('{Enter}')
    expect(pressed).toHaveBeenCalledOnce()
    expect(getComputedStyle(one('#Back')).visibility).toBe('hidden')
    await userEvent.tab()
    await expect.poll(shown).toBe(true)
    await userEvent.tab({ shift: true })
    await userEvent.tab({ shift: true })
    expect(document.activeElement).toBe(one('#Back'))
    await expect.poll(opacity).toBe('1')
  }, 60_000)

  it.each(['dark', 'light'])('can be seen in the few colours of a %s high contrast mode', async (scheme) => {
    const { container, media, one } = await mount({ autoplayNext: true })
    media.advanceTo(600)
    await cdp().send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }, { name: 'prefers-color-scheme', value: scheme }] })
    try {
      const paint = (element: Element, pseudo?: string) => getComputedStyle(element, pseudo).backgroundColor
      const surround = [...container.querySelectorAll('div')].map((element) => paint(element)).find((colour) => !colour.endsWith(', 0)'))
      expect(surround, 'what is around the film, below its controls').toBe('rgb(17, 17, 17)')
      for (const icon of container.querySelectorAll('.control-bar svg')) expect(getComputedStyle(icon).stroke).toBe('rgb(255, 255, 255)')
      expect(paint(one('.progress-bar .play'))).toBe('rgb(255, 0, 51)')
      expect(getComputedStyle(one('.volume-handle').parentElement!).backgroundImage).toContain('gradient')
      await userEvent.click(one('button.settings'))
      const icons = [...container.querySelectorAll('.popover svg')].map((icon) => getComputedStyle(icon).stroke)
      expect(new Set(icons)).toEqual(new Set([scheme === 'dark' ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)']))
      const [track, knob] = [() => paint(one('.switch')), () => paint(one('.switch'), '::after')]
      const before = track()
      expect(knob()).not.toBe(before)
      await userEvent.click(one('[role=switch]'))
      await expect.poll(track).not.toBe(before)
      expect(knob()).not.toBe(track())
      await userEvent.click([...container.querySelectorAll('.popover > div')].find((row) => row.textContent!.startsWith('Playback speed'))!)
      const handle = one('.playback-handle')
      // what shows through has no colour of its own
      const colours = [handle, handle.parentElement!, one('.popover')].map((element) => paint(element).match(/[\d.]+/g)!)
      expect(new Set(colours.map(([red, green, blue, alpha]) => alpha === '0' ? '' : [red, green, blue].join())).size).toBe(3)
    } finally {
      await cdp().send('Emulation.setEmulatedMedia', { features: [] })
    }
  })

  it('hide after a press on the picture that was let go outside the player', async () => {
    const { one, shown } = await mount()
    stopTime()
    await mouseTo(300, 100)
    await press('mousePressed', 300, 100)
    await dragTo(1100, 100)
    await press('mouseReleased', 1100, 100)
    await mouseTo(...centre(one('button.full-screen')))
    await expect.poll(shown).toBe(true)
    await untilHidden(shown)
  }, 60_000)

  it('leave no tooltip behind after a tap', async () => {
    const { container, one } = await mount()
    await tap(...centre(one('button.sound')))
    await wait(500)
    expect(container.querySelector('.mp-tooltip')).toBeNull()
  })

  it('put the offer to skip away while a menu is open', async () => {
    const chapters = [{ start: 0, end: 60, title: 'Prologue' }, { start: 60, end: 150, title: 'Opening' }, { start: 150, end: 1200, title: 'Episode' }]
    const { media, one } = await mount({ chapters, quality: tracks() })
    await userEvent.click(one('button.settings'))
    media.advanceTo(61)
    const offer = () => one('.show > button.skip-chapter')
    await expect.poll(offer).not.toBeNull()
    await expect.poll(() => getComputedStyle(offer()).visibility).toBe('hidden')
    for (const row of one('.popover').children) {
      const { right } = row.getBoundingClientRect()
      expect(row.contains(document.elementFromPoint(right - 20, centre(row)[1])), row.textContent!).toBe(true)
    }
    await userEvent.click(one('button.settings'))
    await expect.poll(() => getComputedStyle(offer()).visibility).toBe('visible')
  })

  it('open a page of a menu in a shadow root', async () => {
    const root = box().attachShadow({ mode: 'open' })
    const container = document.createElement('div')
    container.style.cssText = 'width: 960px; height: 540px;'
    root.append(container)
    const media = createFakeRemoteMedia()
    await render(<CacheProvider value={createCache({ key: 'shadow', container: root })}><MediaPlayer media={media} /></CacheProvider>, { container })
    const pressOn = async (find: () => Element | null | undefined) => {
      await expect.poll(find).toBeTruthy()
      const at = centre(find()!)
      await mouseTo(...at)
      await press('mousePressed', ...at)
      await wait(50)
      await press('mouseReleased', ...at)
    }
    await pressOn(() => container.querySelector('button.settings'))
    await pressOn(() => [...container.querySelectorAll('.popover > div')].find((row) => row.textContent!.startsWith('Playback speed')))
    await expect.poll(() => container.querySelector('.popover')?.className).toContain('playback-rate')
  })

  it.each([['Caps Lock', 'M'], ['a Russian keyboard', 'ь'], ['a Greek keyboard', 'μ']])('hear the key for mute with %s', async (_, key) => {
    const { media } = await mount()
    for (const type of ['keyDown', 'keyUp'] as const) await cdp().send('Input.dispatchKeyEvent', { type, key, code: 'KeyM' })
    await expect.poll(() => media.muted).toBe(true)
  })

  it('leave a film running while the seek bar is held at its end', async () => {
    const bytes = await (await fetch('/test-video.mkv')).arrayBuffer()
    const container = box()
    await render(
      <MediaPlayer {...playerAssets} size={bytes.byteLength} read={async (offset, size) => bytes.slice(offset, offset + size)} settings={{ muted: true }} autoplay />,
      { container },
    )
    const video = () => container.querySelector('video')!
    await expect.poll(() => video()?.currentTime, { timeout: 30_000 }).toBeGreaterThan(0.2)
    let ended = 0
    video().addEventListener('ended', () => { ended++ })
    const { left, right, top, height } = container.querySelector('.progress-bar .padding')!.getBoundingClientRect()
    const y = top + height / 2
    const holdAtEnd = async () => {
      await mouseTo(left + 200, y)
      await press('mousePressed', left + 200, y)
      for (let x = left + 200; x < right + 20; x += 40) await dragTo(x, y)
      await wait(1_500)
      expect(ended).toBe(0)
    }
    // dragged back, it plays on from there
    await holdAtEnd()
    await dragTo(left + 200, y)
    await press('mouseReleased', left + 200, y)
    await expect.poll(() => !video().paused && video().currentTime < 3).toBe(true)
    // let go there, it ends
    await holdAtEnd()
    await press('mouseReleased', right + 10, y)
    await expect.poll(() => ended).toBe(1)
    expect(video().currentTime).toBeCloseTo(video().duration, 1)
  }, 60_000)

  it('all fit into a narrow player', async () => {
    const step = { request: () => {} }
    // an hour long clock
    const { container } = await mount({ duration: 7510, episodeNavigation: { previous: step, next: step } }, box(320, 180))
    const { left, right, top, bottom } = container.getBoundingClientRect()
    const outside = [...container.querySelectorAll('.control-bar .actions :is(button, .time)')].filter((control) => {
      const at = control.getBoundingClientRect()
      return at.left < left || at.right > right || at.top < top || at.bottom > bottom
    })
    expect(outside.map((control) => control.className)).toEqual([])
  })
})

describe('the sliders', () => {
  const slider = (container: Element, name: string) => container.querySelector<HTMLElement>(`[role=slider][aria-label="${name}"]`)!
  const read = (element: Element) => ['valuemin', 'valuemax', 'valuenow', 'valuetext'].map((name) => element.getAttribute(`aria-${name}`))

  it('say what they are and move with the arrow keys', async () => {
    const { container, media, one } = await mount()
    media.advanceTo(65)
    await expect.poll(() => read(slider(container, 'Playback position'))[3]).toBe('1:05')
    expect(read(slider(container, 'Playback position'))[0]).toBe('0')

    const volume = slider(container, 'Volume')
    expect(read(volume)).toEqual(['0', '100', '100', '100%'])
    one('button.sound').focus()
    await userEvent.tab()
    expect(document.activeElement).toBe(volume)
    await userEvent.keyboard('{ArrowLeft}')
    await expect.poll(() => read(volume)[3]).toBe('95%')
    expect(media.currentTime, 'the shortcut skipped as well').toBe(65)
    expect(volume.getBoundingClientRect().width).toBeGreaterThan(40)

    await userEvent.click(one('button.settings'))
    await userEvent.click([...container.querySelectorAll('.popover > div')].find((row) => row.textContent!.startsWith('Playback speed'))!)
    const speed = slider(container, 'Playback speed')
    expect(read(speed)).toEqual(['0.25', '4', '1', '1.00x'])
    speed.focus()
    await userEvent.keyboard('{ArrowRight}')
    await expect.poll(() => media.playbackRate).toBe(1.05)
  })

  it('leave a film where it is that can only be at its beginning, and would start over', async () => {
    const { media, one } = await mount({ chapters: [{ start: 0, end: 60, title: 'One' }, { start: 60, end: 1200, title: 'Two' }] })
    Object.assign(media, { seekable: { length: 1, start: () => 0, end: () => 0 } })
    media.advanceTo(20)
    await userEvent.keyboard('{ArrowRight}')
    await click(...centre(one('.progress-bar .padding')))
    await userEvent.click(one('button.settings'))
    await userEvent.click([...document.querySelectorAll('.popover > div')].find((row) => row.textContent!.startsWith('Chapters'))!)
    await userEvent.click([...document.querySelectorAll('.popover > div')].find((row) => row.textContent!.startsWith('Two'))!)
    await wait(300)
    expect(media.currentTime).toBe(20)
  })

  it('leave the arrow keys to the shortcuts after a press of the mouse', async () => {
    const { container, media, one } = await mount()
    media.advanceTo(65)
    await mouseTo(...centre(one('button.sound')))
    const volume = slider(container, 'Volume')
    await expect.poll(() => volume.getBoundingClientRect().width).toBeGreaterThan(40)
    await wait(300)
    const at = centre(volume)
    await mouseTo(...at)
    await press('mousePressed', ...at)
    await press('mouseReleased', ...at)
    await expect.poll(() => media.volume).toBeLessThan(0.5)
    const chosen = media.volume
    await userEvent.keyboard('{ArrowRight}')
    await expect.poll(() => media.currentTime).toBe(70)
    expect(media.volume).toBe(chosen)
  })

  it('turn the sound off at the left end, and keep it off at a turn of the wheel or an arrow key', async () => {
    const { container, media, one } = await mount()
    await mouseTo(...centre(one('button.sound')))
    const volume = slider(container, 'Volume')
    await expect.poll(() => volume.getBoundingClientRect().width).toBeGreaterThan(40)
    await wait(300)
    const { left, right } = one('.volume-handle').parentElement!.getBoundingClientRect()
    const [, y] = centre(volume)
    await mouseTo(right - 5, y)
    await press('mousePressed', right - 5, y)
    await dragTo(left - 3, y)
    await press('mouseReleased', left - 3, y)
    await expect.poll(() => read(volume)[3]).toBe('0%')
    expect(media.volume).toBe(0)
    expect(one('button.sound').getAttribute('aria-pressed')).toBe('true')

    media.volume = 0.64
    media.muted = true
    await expect.poll(() => read(volume)[3]).toBe('0%')
    volume.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }))
    await expect.poll(() => media.volume).toBeCloseTo(0.75 ** 2)
    await userEvent.keyboard('{ArrowUp}')
    await expect.poll(() => media.volume).toBeCloseTo(0.8 ** 2)
    expect(media.muted).toBe(true)
  })

  it.each<[string, WheelEventInit[], number]>([
    ['three notches of a mouse', Array(3).fill({ deltaY: 100 }), 0.35],
    // Firefox tells these in lines
    ['three notches in Firefox', Array(3).fill({ deltaY: 3, deltaMode: 1 }), 0.35],
    ['two fingers that move by less than a notch', Array(20).fill({ deltaY: 4 }), 0.45],
    ['two fingers that move by three notches', Array(30).fill({ deltaY: 10 }), 0.35],
    ['two fingers that move there and back', [...Array(15).fill({ deltaY: 10 }), ...Array(15).fill({ deltaY: -10 })], 0.45],
    ['two fingers that move sideways', Array(20).fill({ deltaX: 10, deltaY: 1 }), 0.5],
  ])('take %s over the sound button for what they are', async (_, moves, level) => {
    const { media, one } = await mount()
    media.volume = 0.5 ** 2
    for (const move of moves) one('button.sound').dispatchEvent(new WheelEvent('wheel', { ...move, bubbles: true, cancelable: true }))
    await expect.poll(() => Math.sqrt(media.volume!)).toBeCloseTo(level)
  })

  it('take a step for each notch that is turned slowly, however few pixels a Mac makes of it', async () => {
    const { media, one } = await mount()
    media.volume = 0.5 ** 2
    for (let notch = 0; notch < 3; notch++) {
      one('button.sound').dispatchEvent(new WheelEvent('wheel', { deltaY: 4, bubbles: true, cancelable: true }))
      await wait(250)
    }
    expect(Math.sqrt(media.volume!)).toBeCloseTo(0.35)
  })

  it.each<[string, (media: ReturnType<typeof sounding>) => unknown]>([
    ['the keys set', (media) => {
      media.volume = 0.2 ** 2
      return userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}')
    }],
    ['an app kept from an older version', (media) => { media.volume = 1e-8 }],
  ])('read as muted at the zero %s, from where the mute button and its key bring the sound back', async (_, silence) => {
    const { container, media, one } = await mount()
    const button = one('button.sound')
    for (const unmute of [() => userEvent.click(button), () => userEvent.keyboard('m')]) {
      await silence(media)
      await expect.poll(() => read(slider(container, 'Volume'))[3]).toBe('0%')
      expect(button.getAttribute('aria-pressed')).toBe('true')
      await mouseTo(...centre(button))
      await expect.poll(() => container.querySelector('.mp-tooltip')?.textContent).toBe('Unmute (m)')
      await unmute()
      await expect.poll(() => button.getAttribute('aria-pressed')).toBe('false')
      expect([media.volume! > 0, media.muted]).toEqual([true, false])
    }
  })

  it('leave out the volume on an iPhone, which takes one from a page and forgets it', async () => {
    vi.spyOn(Navigator.prototype, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.')
    vi.spyOn(Navigator.prototype, 'maxTouchPoints', 'get').mockReturnValue(5)
    const { container, one } = await mount()
    expect(one('button.sound')).not.toBeNull()
    expect(slider(container, 'Volume')).toBeNull()
  })
})
