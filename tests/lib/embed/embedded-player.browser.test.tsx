import type { EmbeddedPlayerProps, MountPackage } from '../../../src/lib/embed'
import type { PlayerSettings } from '../../../src/lib/react/settings'
import type { MediaPlayerHandle } from '../../../src/lib/remote'

import { StrictMode } from 'react'
import { userEvent } from 'vite-plus/test/browser'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import { EmbeddedPlayer } from '../../../src/lib/embed'
import { mountPage } from './mount'

const PAGE = '/tests/lib/embed/frame.html'
const added: Element[] = []
afterEach(() => {
  for (const element of added.splice(0)) element.remove()
  localStorage.removeItem('player-settings')
})

const box = () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  added.push(container)
  return { container }
}
const reader = async (file: string) => {
  const bytes = await (await fetch(file)).arrayBuffer()
  return { size: bytes.byteLength, read: async (offset: number, size: number) => bytes.slice(offset, offset + size) }
}
const wait = { timeout: 30_000 }

/** In a page that may not start with sound, as before the viewer's first press. A test that ran earlier has pressed something. */
const silent: MountPackage = async (uri, options) => {
  const mounted = await mountPage(PAGE)(uri, options)
  const { prototype } = (options.iframe.contentWindow as Window & typeof globalThis).HTMLMediaElement
  const { play } = prototype
  prototype.play = function () {
    return this.muted ? play.call(this) : Promise.reject(new DOMException('', 'NotAllowedError'))
  }
  return mounted
}

const open = async (props: Omit<EmbeddedPlayerProps, 'mount'> & { mount?: MountPackage }) => {
  let player: MediaPlayerHandle | null = null
  const view = (next: typeof props) => (
    <StrictMode><EmbeddedPlayer mount={mountPage(PAGE)} onPlayer={(opened) => { player = opened }} {...next} /></StrictMode>
  )
  const { container, rerender } = await render(view(props), box())
  await expect.poll(() => player, wait).toBeTruthy()
  const frame = container.querySelector('iframe')!
  const page = () => frame.contentDocument!
  return { frame, page, player: () => player!, update: (next: typeof props) => rerender(view(next)) }
}
const press = async (page: () => Document, selector: string, text?: string) => {
  const find = () => [...page().querySelectorAll<HTMLElement>(selector)].find((element) => !text || element.textContent?.startsWith(text))
  await expect.poll(() => !!find(), wait).toBe(true)
  find()!.click()
}

describe('the viewer\'s player in an app\'s page', () => {
  it('plays what the app reads, reports to it, and opens the next video in the same page', async () => {
    const next = vi.fn(() => { throw new Error('the app failed') })
    const unhandled = vi.fn()
    const first = await reader('/languages.mkv')
    const { frame, page, player, update } = await open({
      mount: silent, video: 1, ...first, title: 'One', autoplay: true, episodeNavigation: { next: { title: 'Two', request: next } },
      chapters: [{ start: 0, end: 10, title: 'Start' }],
    })
    expect(frame.referrerPolicy).toBe('origin')
    expect(frame.allow).toContain('autoplay')
    frame.contentWindow!.addEventListener('unhandledrejection', unhandled)
    await expect.poll(() => player().duration, wait).toBeGreaterThan(5)
    expect(player().chapters).toEqual([{ start: 0, end: 10, title: 'Start' }])
    // starting without sound is not the viewer's choice
    await expect.poll(() => player().currentTime, wait).toBeGreaterThan(0)
    expect(player().muted).toBe(true)
    expect(localStorage.getItem('player-settings')).toBeNull()

    await press(page, 'button.next')
    await expect.poll(() => next.mock.calls.length).toBe(1)
    const { document: before } = frame.contentWindow!
    await update({ video: 2, blob: await (await fetch('/test-video.mp4')).blob(), title: 'Two' })
    await expect.poll(() => page().body.textContent, wait).toContain('Two')
    await expect.poll(() => player().duration, wait).toBeLessThan(6)
    expect(page()).toBe(before)
    expect(page().querySelector('button.next')).toBeNull()
    expect(unhandled).not.toHaveBeenCalled()
  }, 60_000)

  it('plays for an app that answers more than once from one buffer', async () => {
    const { size, read } = await reader('/test-video.mp4')
    const kept = new Map<number, Promise<ArrayBuffer>>()
    const cached = (offset: number, length: number) => {
      if (!kept.has(offset)) kept.set(offset, read(offset, length))
      return kept.get(offset)!
    }
    const { page, player, update } = await open({ video: 1, size, read: cached })
    await expect.poll(() => player().duration, wait).toBeGreaterThan(4)
    await update({ video: 2, size, read: cached, title: 'Again' })
    await expect.poll(() => page().body.textContent, wait).toContain('Again')
    await expect.poll(() => page().querySelector('video')!.duration, { timeout: 8_000 }).toBeGreaterThan(4)
  }, 60_000)

  it('keeps what the viewer chose over what the app asks for, in this video and the next', async () => {
    const choose = (device: PlayerSettings) => localStorage.setItem('player-settings', JSON.stringify({ device }))
    choose({ normalizeVolume: false })
    const autoplay = vi.fn()
    const props = { ...await reader('/languages.mkv'), normalizeVolume: true, autoplayNext: false, onAutoplayNextChange: autoplay }
    const { page, player, update } = await open({ video: 'a', ...props })
    const row = (name: string) => [...page().querySelectorAll('.popover [role=switch]')].find((element) => element.textContent === name)?.getAttribute('aria-checked')
    await expect.poll(() => player().duration, wait).toBeGreaterThan(5)
    // the app plays the next one, so it hears of a choice that comes from the account or another tab
    expect(autoplay).not.toHaveBeenCalled()
    choose({ normalizeVolume: false, autoplayNext: true })
    await expect.poll(() => autoplay.mock.calls).toEqual([[true]])
    await press(page, 'button.settings')
    await expect.poll(() => row('Normalize volume'), wait).toBe('false')
    await press(page, '.popover [role=switch]', 'Normalize volume')
    await expect.poll(() => row('Normalize volume')).toBe('true')
    expect(JSON.parse(localStorage.getItem('player-settings')!).device).toEqual({ normalizeVolume: true, autoplayNext: true })
    await update({ video: 'b', ...props, normalizeVolume: false, title: 'Other' })
    await expect.poll(() => page().body.textContent, wait).toContain('Other')
    // and once more for a video it asks something else for
    await expect.poll(() => autoplay.mock.calls).toEqual([[true], [true]])
    await press(page, 'button.settings')
    await expect.poll(() => row('Normalize volume'), wait).toBe('true')
  }, 60_000)

  it('shows the moments the app keeps, and hands it each change to them', async () => {
    const keep = vi.fn()
    const props = { video: 1, ...await reader('/languages.mkv'), onBookmarksChange: keep }
    const { page, player, update } = await open({ ...props, bookmarks: [{ time: 4, title: 'The bridge' }] })
    await expect.poll(() => player().duration, wait).toBeGreaterThan(5)
    const marks = () => page().querySelectorAll('.saved-moment').length
    await expect.poll(marks, wait).toBe(1)
    await press(page, 'button.settings')
    await press(page, '.popover.menu > div', 'Chapters')
    await press(page, '.track-footer-action', 'Save this moment')
    await expect.poll(() => keep.mock.lastCall).toEqual([[{ time: expect.any(Number) }, { time: 4, title: 'The bridge' }]])
    expect(marks()).toBe(1)
    await update({ ...props, bookmarks: keep.mock.lastCall![0] })
    await expect.poll(marks).toBe(2)
  }, 60_000)

  it('keeps a sleep timer from one video to the next, which keeps one from starting once it has passed', async () => {
    const video = await reader('/test-video.mp4')
    const props = { ...video, autoplay: true, autoplayNext: true }
    const { frame, page, player, update } = await open({ video: 1, ...props })
    const row = () => [...page().querySelectorAll('.popover > div')].find((element) => element.textContent?.startsWith('Sleep timer'))?.textContent?.replace('\u00a0', ' ')
    await press(page, 'button.settings')
    await press(page, '.popover > div', 'Sleep timer')
    await press(page, '.popover > div', '15 minutes')
    await expect.poll(row).toBe('Sleep timer15 min')
    // what an app that plays the next one looks at
    await expect.poll(() => player().sleepTimer ?? 0, wait).toBeGreaterThan(Date.now())

    await update({ video: 2, ...props, title: 'Two' })
    await expect.poll(() => page().body.textContent, wait).toContain('Two')
    await press(page, 'button.settings')
    await expect.poll(row).toBe('Sleep timer15 min')
    await expect.poll(() => player().currentTime, wait).toBeGreaterThan(0)
    player().currentTime = player().duration - 0.2
    await expect.poll(() => player().ended, wait).toBe(true)
    const { Date: clock } = frame.contentWindow as Window & typeof globalThis
    const now = clock.now
    clock.now = () => now() + 15 * 60_000
    await update({ video: 3, ...props, title: 'Three' })
    await expect.poll(() => page().body.textContent, wait).toContain('Three')
    await expect.poll(() => player().sleepTimer).toBeNull()
    await expect.poll(() => player().readyState, wait).toBeGreaterThan(2)
    await press(page, 'button.settings')
    await expect.poll(row).toBe('Sleep timer')
    expect([player().paused, player().currentTime]).toEqual([true, 0])
    // nobody has pressed anything here either
    page().querySelector('video')!.muted = true
    await press(page, 'button.play')
    await expect.poll(() => player().currentTime, wait).toBeGreaterThan(0.5)
  }, 90_000)

  it('tells an app that keeps the sleep timer that an episode it ended is over, though the next one is open by then', async () => {
    const chosen = vi.fn()
    const props = { ...await reader('/test-video.mp4'), autoplayNext: true, sleepTimer: 'episode' as const, onSleepTimerChange: chosen }
    const { page, player, update } = await open({ video: 1, ...props })
    await expect.poll(() => player().duration, wait).toBeGreaterThan(1)
    page().querySelector('video')!.muted = true
    await player().play()
    player().currentTime = player().duration - 0.2
    await expect.poll(() => player().ended, wait).toBe(true)
    expect([player().sleepTimer, chosen.mock.calls]).toEqual(['episode', []])

    await update({ video: 2, ...props, title: 'Two' })
    await expect.poll(() => page().body.textContent, wait).toContain('Two')
    await expect.poll(() => chosen.mock.calls, { timeout: 5_000 }).toEqual([[null]])
  }, 60_000)

  it('leaves the sleep timer to an app that keeps it, off as well', async () => {
    const props = { ...await reader('/test-video.mp4'), autoplayNext: true }
    const { page, update } = await open({ video: 1, ...props })
    const row = () => [...page().querySelectorAll('.popover > div')].find((element) => element.textContent?.startsWith('Sleep timer'))?.textContent?.replace('\u00a0', ' ')
    await press(page, 'button.settings')
    await press(page, '.popover > div', 'Sleep timer')
    await press(page, '.popover > div', '15 minutes')
    await expect.poll(row).toBe('Sleep timer15 min')

    const chosen = vi.fn()
    await update({ video: 2, ...props, title: 'Two', sleepTimer: null, onSleepTimerChange: chosen })
    await expect.poll(() => page().body.textContent, wait).toContain('Two')
    await press(page, 'button.settings')
    await expect.poll(row).toBe('Sleep timer')
    await press(page, '.popover > div', 'Sleep timer')
    await press(page, '.popover > div', 'End of this episode')
    await expect.poll(() => chosen.mock.calls).toEqual([['episode']])
  }, 60_000)

  it('tells the app when its controls hide, and when they are back', async () => {
    const { page, player } = await open({ video: 1, ...await reader('/languages.mkv'), autoplay: true })
    await expect.poll(() => player().duration, wait).toBeGreaterThan(5)
    const move = () => page().querySelector('.video')!.dispatchEvent(
      new PointerEvent('pointermove', { clientX: 90, clientY: 90, bubbles: true, pointerType: 'mouse' }))
    move()
    expect(player().controlsVisible).toBe(true)
    await expect.poll(() => player().controlsVisible, { timeout: 10_000 }).toBe(false)
    move()
    await expect.poll(() => player().controlsVisible).toBe(true)
  }, 60_000)

  it('starts where the app asks, and gives it the keys the player does not use', async () => {
    const keys: string[] = []
    const heard = (event: KeyboardEvent) => { keys.push(event.key) }
    document.addEventListener('keydown', heard)
    try {
      const { page, player } = await open({ video: 1, ...await reader('/normalizer-aac.mkv'), startAt: 21.5 })
      await expect.poll(() => player().currentTime, wait).toBeCloseTo(21.5, 0)
      page().querySelector<HTMLElement>('button.settings')!.focus()
      await userEvent.keyboard('m')
      await expect.poll(() => player().muted).toBe(true)
      // the browser's own: they press the button and move the focus
      await userEvent.keyboard('{Enter}')
      await expect.poll(() => !!page().querySelector('.popover')).toBe(true)
      await userEvent.keyboard('{Tab}')
      await userEvent.keyboard('{Escape}{Escape}')
      await expect.poll(() => keys).toEqual(['Escape'])
    } finally {
      document.removeEventListener('keydown', heard)
    }
  }, 60_000)

  it('closes the modal dialog it is in with Escape, unless the app has its own use for the key', async () => {
    let taken = true
    let player: MediaPlayerHandle | null = null
    const { container } = await render(
      <dialog ref={(dialog) => dialog?.showModal()} onKeyDown={(event) => { if (taken) event.preventDefault() }}>
        <EmbeddedPlayer mount={mountPage(PAGE)} video={1} onPlayer={(opened) => { player = opened }} />
      </dialog>, box(),
    )
    await expect.poll(() => player, wait).toBeTruthy()
    const dialog = container.querySelector('dialog')!
    const heard: string[] = []
    dialog.addEventListener('keydown', () => heard.push('keydown'))
    dialog.addEventListener('cancel', () => heard.push('cancel'))
    dialog.querySelector('iframe')!.focus()
    await userEvent.keyboard('{Escape}')
    await expect.poll(() => heard).toEqual(['keydown'])
    expect(dialog.open).toBe(true)
    taken = false
    await userEvent.keyboard('{Escape}')
    await expect.poll(() => dialog.open).toBe(false)
    expect(heard).toEqual(['keydown', 'keydown', 'cancel'])
  }, 60_000)

  it('leaves the keys to the app until the player is there', async () => {
    const { container } = await render(
      <dialog ref={(dialog) => dialog?.showModal()}><EmbeddedPlayer mount={() => new Promise(() => {})} video={1} /></dialog>, box(),
    )
    const dialog = container.querySelector('dialog')!
    // beside the ring in its middle
    await userEvent.click(dialog.querySelector('iframe')!, { force: true, position: { x: 20, y: 20 } })
    await userEvent.keyboard('{Escape}')
    await expect.poll(() => dialog.open).toBe(false)
  })

  it('takes only the options an app has, as plain data, and tells it nothing of what the viewer picks', async () => {
    const iframe = document.createElement('iframe')
    box().container.append(iframe)
    const { size, read } = await reader('/languages.mkv')
    const heard: string[] = []
    const end = new AbortController()
    // any page can frame the player and speak to it without the component
    const { remote } = await mountPage(PAGE)('npm:@banou/media-player', {
      iframe, widget: 'player', protocol: 'fkn-video-player@1', signal: end.signal,
      payload: { call: async (_: number, path: string, range: [number, number]) => { if (path === 'read') return read(...range); heard.push(path) }, key: () => {} },
    })
    const { show } = remote as { show: (video: number, options: unknown[]) => Promise<void> }
    try {
      const picks = 'onPreferredSubtitleLanguageChange'
      await show(1, [['read', undefined, ['read']], ['size', size, []], ['title', 'One', []], ['overlay', 'Drawn by the app', []], [picks, undefined, [picks]]])
      const page = () => iframe.contentDocument!
      const row = (text: string) => [...page().querySelectorAll('.track-list > div')].find((element) => element.textContent?.startsWith(text))
      // a track the app turns on is not the viewer's choice of language, for all their videos everywhere
      const german = { id: 'de', language: 'de', label: 'Deutsch', format: 'srt', content: '1\n00:00:00,000 --> 00:00:04,000\nHallo\n' }
      await show(1, [['externalSubtitles', [german], []], ['externalSubtitleSelection', { id: 'de', seq: 1 }, []]])
      await press(page, 'button.subtitles')
      await expect.poll(() => row('Deutsch')?.getAttribute('aria-pressed'), wait).toBe('true')
      expect(localStorage.getItem('player-settings')).toBeNull()
      await press(page, 'button.subtitles')
      await press(page, 'button.subtitles')
      await press(page, '.track-list > div', 'Japanese')
      await press(page, 'button.subtitles')
      await expect.poll(() => row('Japanese')?.getAttribute('aria-pressed'), wait).toBe('true')
      expect(page().body.textContent).not.toContain('Drawn by the app')

      const element = { $$typeof: Symbol.for('react.transitional.element'), type: 'form', key: null, props: { children: 'Your password' }, _store: {} }
      await expect(show(1, [['title', element, []]])).rejects.toThrow()
      await show(1, [['episodeNavigation', { next: { title: 'Two' } }, ['episodeNavigation.next.request']]])
      await expect.poll(() => !!page().querySelector('button.next'), wait).toBe(true)
      expect(page().querySelector('form')).toBeNull()
      expect(heard).toEqual([])
      expect(JSON.parse(localStorage.getItem('player-settings')!).device).toEqual({ subtitleLanguage: 'ja' })
    } finally {
      end.abort()
    }
  }, 60_000)

  it('tells the app of an option that cannot cross, which would leave it a player with none', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { update, player } = await open({ video: 1, title: Symbol.for('one') as never })
      await expect.poll(() => warn.mock.calls.length).toBe(1)
      await update({ video: 2, ...await reader('/test-video.mp4') })
      await expect.poll(() => player().duration, wait).toBeGreaterThan(4)
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  }, 60_000)

  it('sends only what has changed, however often the app renders', async () => {
    const show = vi.fn(async () => {})
    const mount: MountPackage = async () => ({ remote: { show }, port: new MessageChannel().port1, closed: new Promise(() => {}) })
    const view = (video: number, title: string) => (
      <EmbeddedPlayer mount={mount} video={video} title={title} size={1} read={async () => new ArrayBuffer(1)} episodeNavigation={{ next: { title: 'Next', request: () => {} } }} />
    )
    const { rerender } = await render(view(1, 'One'), box())
    await expect.poll(() => show.mock.calls.length).toBe(1)
    await rerender(view(1, 'One'))
    await rerender(view(1, 'Two'))
    await rerender(view(2, 'Two'))
    const next = ['episodeNavigation', { next: { title: 'Next', request: undefined } }, ['episodeNavigation.next.request']]
    const all = (title: string) => [['read', undefined, ['read']], ['size', 1, []], ['title', title, []], next]
    expect(show.mock.calls).toEqual([[1, all('One')], [1, [['title', 'Two', []]]], [2, all('Two')]])
  })

  it('leaves the viewer where they are, and paused, when they switch the audio', async () => {
    const { page, player } = await open({ video: 1, ...await reader('/languages.mkv'), startAt: 0.5, autoplay: true })
    await expect.poll(() => player().currentTime, wait).toBeGreaterThan(0.5)
    const video = page().querySelector('video')!
    const seeked = () => new Promise((resolve) => video.addEventListener('seeked', () => resolve([video.currentTime, video.paused]), { once: true }))
    video.pause()
    const there = seeked()
    video.currentTime = 5
    expect(await there).toEqual([5, true])
    const again = seeked()
    await press(page, 'button.settings')
    await press(page, '.popover.menu > div', 'Audio')
    await press(page, '.track-list > div', 'Japanese')
    expect(await again).toEqual([5, true])
  }, 60_000)

  it('opens once more, where it was, after FKN has replaced its page, then gives way to the app\'s own player', async () => {
    const { container } = box()
    const seen: (MediaPlayerHandle | null)[] = []
    const file = await reader('/normalizer-aac.mkv')
    // FKN gives each opening an address of its own
    let openings = 0
    const mount: MountPackage = (...args) => mountPage(PAGE + '?' + ++openings)(...args)
    const { length } = history
    await render(<EmbeddedPlayer mount={mount} video={1} {...file} autoplay fallback={<b>Own player</b>} onPlayer={(player) => seen.push(player)} />, { container })
    await expect.poll(() => seen[0]?.currentTime ?? 0, wait).toBeGreaterThan(0)
    seen[0]!.pause()
    const arrived = new Promise((resolve) => seen[0]!.addEventListener('seeked', resolve, { once: true }))
    seen[0]!.currentTime = 33
    await arrived
    const reload = () => container.querySelector('iframe')!.contentWindow!.location.reload()
    reload()
    await expect.poll(() => seen[2]?.currentTime ?? 0, wait).toBeCloseTo(33, 0)
    expect([seen[1], seen[2]!.paused]).toEqual([null, true])
    // or Back would step the frame instead of the app
    expect(history.length).toBe(length)
    reload()
    await expect.poll(() => container.textContent, wait).toBe('Own player')
    expect(container.querySelector('iframe')).toBeNull()
  }, 90_000)

  it('gives way to the app\'s own player when it does not open in time, as behind a question nobody sees', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const mount: MountPackage = (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
      const { container } = await render(<EmbeddedPlayer mount={mount} video={1} fallback={<b>Own player</b>} />, box())
      await vi.advanceTimersByTimeAsync(11_000)
      expect(container.querySelector('iframe')).not.toBeNull()
      await vi.advanceTimersByTimeAsync(1_000)
      await expect.poll(() => container.textContent).toBe('Own player')
    } finally {
      vi.useRealTimers()
      warn.mockRestore()
    }
  })

  it.for<[string, MountPackage]>([
    ['is refused', async () => { throw Object.assign(new Error('declined'), { code: 'denied' }) }],
    ['cannot load its own code', mountPage(PAGE + '?broken')],
  ])('gives way to the app\'s own player when it %s', async ([, mount]) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { container } = await render(<EmbeddedPlayer mount={mount} video={1} fallback={<b>Own player</b>} />, box())
      await expect.poll(() => container.textContent, { timeout: 5_000 }).toBe('Own player')
    } finally {
      warn.mockRestore()
    }
  })
})
