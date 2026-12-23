import type { ExternalSubtitleTrack, MediaPlayerRemoteOptions } from '../../../src/lib'
import type { SourceState } from '../../../src/lib/react/source-feature'

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import { playerAssets } from '../../../src/asset-urls'
import { allowAutoplay } from '../../../src/lib/engine/autoplay'
import { usePlayer } from '../../../src/lib/react/player'
import MediaPlayer from '../../../src/lib/react/video-player'
import { createFakeRemoteMedia } from './remote-media.fixture'

type WebKitVideo = HTMLVideoElement & {
  webkitSupportsFullscreen?: boolean
  webkitDisplayingFullscreen?: boolean
  webkitPresentationMode?: 'inline' | 'fullscreen' | 'picture-in-picture'
  webkitSupportsPresentationMode?: (mode: 'inline' | 'fullscreen' | 'picture-in-picture') => boolean
  webkitSetPresentationMode?: (mode: 'inline' | 'fullscreen' | 'picture-in-picture') => void
  webkitEnterFullscreen?: () => void
  webkitExitFullscreen?: () => void
  webkitEnterFullScreen?: () => void
  webkitExitFullScreen?: () => void
}

const restores: Array<() => void> = []

const stubDescriptor = (target: object, key: PropertyKey, descriptor: PropertyDescriptor) => {
  const prev = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, descriptor)
  restores.push(() => {
    if (prev) Object.defineProperty(target, key, prev)
    else Reflect.deleteProperty(target, key)
  })
}

const mountLocalPlayer = async () => {
  const container = document.createElement('div')
  container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 390px; height: 220px;'
  document.body.append(container)
  restores.push(() => container.remove())
  await render(<MediaPlayer {...playerAssets} />, { container })
  await expect.poll(() => !!container.querySelector('button.full-screen'), { timeout: 5000 }).toBe(true)
  await expect.poll(() => !!container.querySelector('video'), { timeout: 5000 }).toBe(true)
  return {
    container,
    button: container.querySelector('button.full-screen')! as HTMLButtonElement,
    video: container.querySelector('video')! as WebKitVideo,
  }
}

const stubIPhoneFullscreen = () => {
  stubDescriptor(HTMLVideoElement.prototype, 'webkitEnterFullscreen', { value: () => {}, writable: true, configurable: true })
  stubDescriptor(Document.prototype, 'fullscreenEnabled', { get: () => false, configurable: true })
  stubDescriptor(Document.prototype, 'webkitFullscreenEnabled', { get: () => false, configurable: true })
  stubDescriptor(Element.prototype, 'requestFullscreen', { value: undefined, writable: true, configurable: true })
  stubDescriptor(Element.prototype, 'webkitRequestFullscreen', { value: undefined, writable: true, configurable: true })
}

/** Lines from the first second on, one for each second. */
const subtitle = (id: string, ...lines: string[]): ExternalSubtitleTrack => ({
  id, language: id, label: id, format: 'srt',
  content: lines.map((line, index) => `${index + 1}\n00:00:0${index + 1},000 --> 00:00:0${index + 2},000\n${line}\n`).join('\n'),
})
/** The lines that the phone itself draws. */
const linesOf = (video: HTMLVideoElement) => [...video.textTracks].filter(({ mode }) => mode === 'showing')
  .flatMap(({ cues }) => [...cues!] as VTTCue[]).map(({ startTime, endTime, text }) => [startTime, endTime, text])

afterEach(async () => {
  while (restores.length > 0) restores.pop()!()
  if (document.fullscreenElement) await document.exitFullscreen()
})

describe('Mobile Safari fullscreen on @banou/media-player', () => {
  it('calls video.webkitEnterFullscreen synchronously, syncs aria-pressed via webkitbeginfullscreen/webkitendfullscreen, and exits via webkitExitFullscreen', async () => {
    stubIPhoneFullscreen()
    const { button, video } = await mountLocalPlayer()

    let displaying = false
    const calls: string[] = []
    stubDescriptor(video, 'webkitSetPresentationMode', { value: undefined, writable: true, configurable: true })
    stubDescriptor(video, 'webkitDisplayingFullscreen', { get: () => displaying, configurable: true })
    stubDescriptor(video, 'webkitEnterFullscreen', {
      value: () => {
        calls.push('enter')
        displaying = true
      },
      writable: true,
      configurable: true,
    })
    stubDescriptor(video, 'webkitExitFullscreen', {
      value: () => {
        calls.push('exit')
        displaying = false
      },
      writable: true,
      configurable: true,
    })

    // Click synchronously so user activation has not yielded past any microtask before webkitEnterFullscreen runs.
    let callsDuringDispatch = 0
    const onWindowClick = () => { callsDuringDispatch = calls.length }
    window.addEventListener('click', onWindowClick)
    restores.push(() => window.removeEventListener('click', onWindowClick))
    button.click()
    expect(callsDuringDispatch).toBe(1)
    expect(calls).toEqual(['enter'])

    video.dispatchEvent(new Event('webkitbeginfullscreen'))
    await expect.poll(() => button.getAttribute('aria-pressed'), { timeout: 3000 }).toBe('true')

    button.click()
    expect(calls).toEqual(['enter', 'exit'])

    video.dispatchEvent(new Event('webkitendfullscreen'))
    await expect.poll(() => button.getAttribute('aria-pressed'), { timeout: 3000 }).toBe('false')
  })

  it('uses legacy uppercase webkitEnterFullScreen and webkitExitFullScreen aliases', async () => {
    stubIPhoneFullscreen()
    const { button, video } = await mountLocalPlayer()

    let displaying = false
    const calls: string[] = []
    stubDescriptor(video, 'webkitSetPresentationMode', { value: undefined, writable: true, configurable: true })
    stubDescriptor(video, 'webkitDisplayingFullscreen', { get: () => displaying, configurable: true })
    stubDescriptor(video, 'webkitEnterFullscreen', { value: undefined, writable: true, configurable: true })
    stubDescriptor(video, 'webkitExitFullscreen', { value: undefined, writable: true, configurable: true })
    stubDescriptor(video, 'webkitEnterFullScreen', {
      value: () => { calls.push('Enter'); displaying = true },
      writable: true,
      configurable: true,
    })
    stubDescriptor(video, 'webkitExitFullScreen', {
      value: () => { calls.push('Exit'); displaying = false },
      writable: true,
      configurable: true,
    })

    button.click()
    expect(calls).toEqual(['Enter'])
    video.dispatchEvent(new Event('webkitbeginfullscreen'))
    await expect.poll(() => button.getAttribute('aria-pressed'), { timeout: 3000 }).toBe('true')

    button.click()
    expect(calls).toEqual(['Enter', 'Exit'])
    video.dispatchEvent(new Event('webkitendfullscreen'))
    await expect.poll(() => button.getAttribute('aria-pressed'), { timeout: 3000 }).toBe('false')
  })

  it('falls back to webkitEnterFullscreen when webkitSupportsPresentationMode refuses fullscreen', async () => {
    stubIPhoneFullscreen()
    const { button, video } = await mountLocalPlayer()

    const calls: string[] = []
    stubDescriptor(video, 'webkitSupportsPresentationMode', { value: () => false, writable: true, configurable: true })
    stubDescriptor(video, 'webkitSetPresentationMode', {
      value: (mode: string) => calls.push(`pres:${mode}`),
      writable: true,
      configurable: true,
    })
    stubDescriptor(video, 'webkitEnterFullscreen', {
      value: () => calls.push('enter'),
      writable: true,
      configurable: true,
    })

    button.click()
    expect(calls).toEqual(['enter'])
  })

  it('uses webkitSetPresentationMode when fullscreen presentation mode is supported', async () => {
    stubIPhoneFullscreen()
    const { button, video } = await mountLocalPlayer()

    let mode: 'inline' | 'fullscreen' = 'inline'
    const calls: string[] = []
    stubDescriptor(video, 'webkitPresentationMode', { get: () => mode, configurable: true })
    stubDescriptor(video, 'webkitSupportsPresentationMode', {
      value: (next: string) => next === 'fullscreen',
      writable: true,
      configurable: true,
    })
    stubDescriptor(video, 'webkitSetPresentationMode', {
      value: (next: 'inline' | 'fullscreen') => { calls.push(next); mode = next },
      writable: true,
      configurable: true,
    })

    button.click()
    expect(calls).toEqual(['fullscreen'])
    video.dispatchEvent(new Event('webkitpresentationmodechanged'))
    await expect.poll(() => button.getAttribute('aria-pressed'), { timeout: 3000 }).toBe('true')

    button.click()
    expect(calls).toEqual(['fullscreen', 'inline'])
    video.dispatchEvent(new Event('webkitpresentationmodechanged'))
    await expect.poll(() => button.getAttribute('aria-pressed'), { timeout: 3000 }).toBe('false')
  })

  it('falls back to video.webkitEnterFullscreen when container requestFullscreen rejects', async () => {
    stubDescriptor(Document.prototype, 'fullscreenEnabled', { get: () => true, configurable: true })
    stubDescriptor(Element.prototype, 'requestFullscreen', {
      value: () => Promise.reject(new DOMException('denied', 'NotAllowedError')),
      writable: true,
      configurable: true,
    })
    const { button, video } = await mountLocalPlayer()

    const calls: string[] = []
    stubDescriptor(video, 'webkitEnterFullscreen', {
      value: () => calls.push('enter'),
      writable: true,
      configurable: true,
    })

    button.click()
    await expect.poll(() => calls.length, { timeout: 3000 }).toBe(1)
    expect(calls).toEqual(['enter'])
  })

  it('swallows synchronous InvalidStateError from webkitEnterFullscreen without unhandled rejections', async () => {
    stubIPhoneFullscreen()
    const { button, video } = await mountLocalPlayer()

    const unhandled: unknown[] = []
    const onUnhandled = (event: PromiseRejectionEvent) => unhandled.push(event.reason)
    window.addEventListener('unhandledrejection', onUnhandled)
    restores.push(() => window.removeEventListener('unhandledrejection', onUnhandled))

    const enterCalls: string[] = []
    stubDescriptor(video, 'webkitSetPresentationMode', { value: undefined, writable: true, configurable: true })
    stubDescriptor(video, 'webkitEnterFullscreen', {
      value: () => {
        enterCalls.push('enter')
        throw new DOMException('InvalidStateError', 'InvalidStateError')
      },
      writable: true,
      configurable: true,
    })

    button.click()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(enterCalls).toEqual(['enter'])
    expect(unhandled).toEqual([])
  })

  it('swallows synchronous InvalidStateError from chrome double-click without unhandled rejections', async () => {
    stubIPhoneFullscreen()
    const { container, video } = await mountLocalPlayer()

    const unhandled: unknown[] = []
    const onUnhandled = (event: PromiseRejectionEvent) => unhandled.push(event.reason)
    window.addEventListener('unhandledrejection', onUnhandled)
    restores.push(() => window.removeEventListener('unhandledrejection', onUnhandled))

    const enterCalls: string[] = []
    stubDescriptor(video, 'webkitSetPresentationMode', { value: undefined, writable: true, configurable: true })
    stubDescriptor(video, 'webkitEnterFullscreen', {
      value: () => {
        enterCalls.push('enter')
        throw new DOMException('InvalidStateError', 'InvalidStateError')
      },
      writable: true,
      configurable: true,
    })

    const videoBox = container.querySelector('.video')!
    videoBox.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(enterCalls).toEqual(['enter'])
    expect(unhandled).toEqual([])
  })

  it('reports fullscreenAvailability as available under iPhone Safari stubs', async () => {
    stubIPhoneFullscreen()
    stubDescriptor(HTMLVideoElement.prototype, 'webkitSetPresentationMode', {
      value: undefined,
      writable: true,
      configurable: true,
    })
    stubDescriptor(HTMLVideoElement.prototype, 'webkitEnterFullscreen', {
      value: () => {},
      writable: true,
      configurable: true,
    })

    const seen: string[] = []
    const Probe = () => {
      const availability = usePlayer((state) => state.fullscreenAvailability)
      if (seen.at(-1) !== availability) seen.push(availability)
      return null
    }

    const container = document.createElement('div')
    container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 390px; height: 220px;'
    document.body.append(container)
    restores.push(() => container.remove())
    await render(<MediaPlayer {...playerAssets}><Probe /></MediaPlayer>, { container })
    await expect.poll(() => seen.includes('available'), { timeout: 3000 }).toBe(true)
  })

  it('exits webkitDisplayingFullscreen inside a shadow root even when native controls entered fullscreen', async () => {
    stubIPhoneFullscreen()
    const host = document.createElement('div')
    document.body.append(host)
    restores.push(() => host.remove())
    const shadow = host.attachShadow({ mode: 'open' })
    const container = document.createElement('div')
    container.style.cssText = 'width: 390px; height: 220px;'
    shadow.append(container)

    await render(<MediaPlayer {...playerAssets} />, { container })
    await expect.poll(() => !!container.querySelector('button.full-screen'), { timeout: 5000 }).toBe(true)
    const button = container.querySelector('button.full-screen')! as HTMLButtonElement
    const video = container.querySelector('video')! as WebKitVideo

    let displaying = true
    const calls: string[] = []
    stubDescriptor(video, 'webkitDisplayingFullscreen', { get: () => displaying, configurable: true })
    stubDescriptor(video, 'webkitExitFullscreen', {
      value: () => {
        calls.push('exit')
        displaying = false
      },
      writable: true,
      configurable: true,
    })

    video.dispatchEvent(new Event('webkitbeginfullscreen'))
    await expect.poll(() => button.getAttribute('aria-pressed'), { timeout: 3000 }).toBe('true')

    button.click()
    expect(calls).toEqual(['exit'])
  })

  it('drives Mobile Safari fullscreen via the f keyboard shortcut', async () => {
    stubIPhoneFullscreen()
    const { button, video } = await mountLocalPlayer()

    let displaying = false
    const calls: string[] = []
    stubDescriptor(video, 'webkitSetPresentationMode', { value: undefined, writable: true, configurable: true })
    stubDescriptor(video, 'webkitDisplayingFullscreen', { get: () => displaying, configurable: true })
    stubDescriptor(video, 'webkitEnterFullscreen', {
      value: () => { calls.push('enter'); displaying = true },
      writable: true,
      configurable: true,
    })
    stubDescriptor(video, 'webkitExitFullscreen', {
      value: () => { calls.push('exit'); displaying = false },
      writable: true,
      configurable: true,
    })

    await userEvent.keyboard('f')
    expect(calls).toEqual(['enter'])
    video.dispatchEvent(new Event('webkitbeginfullscreen'))
    await expect.poll(() => button.getAttribute('aria-pressed'), { timeout: 3000 }).toBe('true')

    await userEvent.keyboard('f')
    expect(calls).toEqual(['enter', 'exit'])
    video.dispatchEvent(new Event('webkitendfullscreen'))
    await expect.poll(() => button.getAttribute('aria-pressed'), { timeout: 3000 }).toBe('false')
  })

  it('keeps HostFullscreen precedence over Mobile Safari video fallback', async () => {
    stubIPhoneFullscreen()
    const container = document.createElement('div')
    container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 390px; height: 220px;'
    document.body.append(container)
    restores.push(() => container.remove())

    const hostRequest = vi.fn()
    await render(<MediaPlayer {...playerAssets} fullscreen={{ active: false, request: hostRequest }} />, { container })
    await expect.poll(() => !!container.querySelector('button.full-screen'), { timeout: 5000 }).toBe(true)

    const button = container.querySelector('button.full-screen')! as HTMLButtonElement
    const video = container.querySelector('video')! as WebKitVideo
    const enter = vi.fn()
    stubDescriptor(video, 'webkitEnterFullscreen', { value: enter, writable: true, configurable: true })

    button.click()
    expect(hostRequest).toHaveBeenCalledTimes(1)
    expect(enter).not.toHaveBeenCalled()
  })

  it('reports fullscreenAvailability as unsupported in restricted iframes with fullscreenEnabled disabled', async () => {
    stubDescriptor(Document.prototype, 'fullscreenEnabled', { get: () => false, configurable: true })
    stubDescriptor(Document.prototype, 'webkitFullscreenEnabled', { get: () => false, configurable: true })
    stubDescriptor(HTMLVideoElement.prototype, 'webkitSetPresentationMode', { value: undefined, writable: true, configurable: true })
    stubDescriptor(HTMLVideoElement.prototype, 'webkitEnterFullscreen', { value: undefined, writable: true, configurable: true })
    stubDescriptor(HTMLVideoElement.prototype, 'webkitEnterFullScreen', { value: undefined, writable: true, configurable: true })

    const seen: string[] = []
    const Probe = () => {
      const availability = usePlayer((state) => state.fullscreenAvailability)
      if (seen.at(-1) !== availability) seen.push(availability)
      return null
    }

    const container = document.createElement('div')
    container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 390px; height: 220px;'
    document.body.append(container)
    restores.push(() => container.remove())
    await render(<MediaPlayer {...playerAssets}><Probe /></MediaPlayer>, { container })
    await expect.poll(() => seen.includes('unsupported'), { timeout: 3000 }).toBe(true)
    expect(seen).not.toContain('available')
  })

  it('reports fullscreenAvailability as unsupported on remote proxy media when document fullscreen is disabled on iPhone', async () => {
    stubIPhoneFullscreen()
    stubDescriptor(HTMLVideoElement.prototype, 'webkitSetPresentationMode', { value: undefined, writable: true, configurable: true })
    stubDescriptor(HTMLVideoElement.prototype, 'webkitEnterFullscreen', { value: () => {}, writable: true, configurable: true })

    const seen: string[] = []
    const Probe = () => {
      const availability = usePlayer((state) => state.fullscreenAvailability)
      if (seen.at(-1) !== availability) seen.push(availability)
      return null
    }

    const remoteMedia = createFakeRemoteMedia({ duration: 60 })
    const container = document.createElement('div')
    container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 390px; height: 220px;'
    document.body.append(container)
    restores.push(() => container.remove())
    await render(<MediaPlayer media={remoteMedia}><Probe /></MediaPlayer>, { container })
    await expect.poll(() => seen.includes('unsupported'), { timeout: 3000 }).toBe(true)
    expect(seen).not.toContain('available')
  })

  it('has a button only where something can fill the screen', async () => {
    stubIPhoneFullscreen()
    const offered = async (props: Pick<MediaPlayerRemoteOptions, 'media' | 'fullscreen'>) => {
      const container = document.createElement('div')
      container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 390px; height: 220px;'
      document.body.append(container)
      restores.push(() => container.remove())
      await render(<MediaPlayer {...props} />, { container })
      await expect.poll(() => !!container.querySelector('button.settings')).toBe(true)
      return !!container.querySelector('button.full-screen')
    }
    const remote = createFakeRemoteMedia()
    expect(await offered({ media: document.createElement('video') })).toBe(true)
    expect(await offered({ media: document.createElement('audio') })).toBe(false)
    expect(await offered({ media: remote })).toBe(false)
    expect(await offered({ media: Object.assign(createFakeRemoteMedia(), { requestFullscreen: async () => {} }) })).toBe(true)
    expect(await offered({ media: remote, fullscreen: { active: false, request: () => {} } })).toBe(true)
  })

  it('takes the lines of the chosen subtitle along, which only the phone itself can draw there', async () => {
    stubIPhoneFullscreen()
    const bytes = await (await fetch('/test-video.mkv')).arrayBuffer()
    const tracks = [subtitle('en', 'Tom <3 & Ann,\n<i>as ever</i>', 'Later'), subtitle('fr', 'Tom', 'Later')]
    let store: SourceState
    const Store = () => { store = usePlayer((state) => state); return null }
    const player = (id: string) => (
      <MediaPlayer {...playerAssets} size={bytes.byteLength} read={async (offset, size) => bytes.slice(offset, offset + size)}
        externalSubtitles={tracks} externalSubtitleSelection={{ id, seq: tracks.findIndex((track) => track.id === id) + 1 }}>
        <Store />
      </MediaPlayer>
    )
    const container = document.createElement('div')
    container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 390px; height: 220px;'
    document.body.append(container)
    restores.push(() => container.remove())
    const screen = await render(player('en'), { container })
    const video = () => container.querySelector('video')!
    const lines = () => linesOf(video())
    let displaying = false
    stubDescriptor(video(), 'webkitDisplayingFullscreen', { get: () => displaying, configurable: true })
    const show = (on: boolean) => {
      displaying = on
      video().dispatchEvent(new Event(on ? 'webkitbeginfullscreen' : 'webkitendfullscreen'))
    }
    await expect.poll(() => store.subtitleCues().length, { timeout: 20_000 }).toBe(2)
    expect(lines()).toEqual([])

    show(true)
    await expect.poll(lines).toEqual([[1, 2, 'Tom &lt;3 &amp; Ann,\n<i>as ever</i>'], [2, 3, 'Later']])
    const later = video().textTracks[0]!.cues![1]
    await screen.rerender(player('fr'))
    await expect.poll(lines).toEqual([[1, 2, 'Tom'], [2, 3, 'Later']])
    expect(video().textTracks[0]!.cues![1], 'a line that stays was taken off the screen').toBe(later)
    store!.subtitleSettings!.setOffset(0.5)
    await expect.poll(lines).toEqual([[1.5, 2.5, 'Tom'], [2.5, 3.5, 'Later']])

    // off in the phone's own menu, and still so when the phone is turned
    video().textTracks[0]!.mode = 'disabled'
    container.style.width = '700px'
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(lines()).toEqual([])

    show(false)
    show(true)
    await expect.poll(() => lines().length).toBe(2)
    expect(video().textTracks.length).toBe(1)
  })

  it('takes them along into the window that Chrome on Android makes of a page in full screen', async () => {
    const bytes = await (await fetch('/test-video.mkv')).arrayBuffer()
    const container = document.createElement('div')
    container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 390px; height: 220px;'
    document.body.append(container)
    restores.push(() => container.remove())
    await render(
      <MediaPlayer {...playerAssets} size={bytes.byteLength} read={async (offset, size) => bytes.slice(offset, offset + size)}
        externalSubtitles={[subtitle('en', 'One')]} externalSubtitleSelection={{ id: 'en', seq: 1 }} />,
      { container },
    )
    const lines = () => linesOf(container.querySelector('video')!)
    await expect.poll(() => container.querySelector('canvas')).toBeTruthy()
    stubDescriptor(document, 'fullscreenElement', { value: container, configurable: true })
    expect(lines()).toEqual([])
    // all that tells of it: the style sheet that Chrome gives the page
    const alone = document.createElement('style')
    alone.textContent = ':has(video) > :not(:has(video), video) { display: none !important }'
    document.head.append(alone)
    await expect.poll(lines).toEqual([[1, 2, 'One']])
    alone.remove()
    await expect.poll(lines).toEqual([])
  })

  it('stays open from one player to the next on the element of a tap, with the lines of each', async () => {
    stubIPhoneFullscreen()
    const bytes = await (await fetch('/test-video.mkv')).arrayBuffer()
    const player = (name: string) => (
      <MediaPlayer key={name} {...playerAssets} size={bytes.byteLength} read={async (offset, size) => bytes.slice(offset, offset + size)}
        externalSubtitles={[subtitle(name, name)]} externalSubtitleSelection={{ id: name, seq: 1 }} normalizeVolume={false} />
    )
    const container = document.createElement('div')
    container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 390px; height: 220px;'
    document.body.append(container)
    restores.push(() => container.remove())
    const video = allowAutoplay()
    const screen = await render(player('One'), { container })

    let displaying = true
    stubDescriptor(video, 'webkitDisplayingFullscreen', { get: () => displaying, configurable: true })
    video.dispatchEvent(new Event('webkitbeginfullscreen'))
    // Safari looks soon after the element has gone from the page whether it is back
    const leaves = new MutationObserver(() => { displaying &&= video.isConnected })
    leaves.observe(container, { childList: true, subtree: true })
    const shown = () => ({ displaying, lines: linesOf(video) })
    await expect.poll(shown, { timeout: 20_000 }).toEqual({ displaying: true, lines: [[1, 2, 'One']] })
    await screen.rerender(player('Two'))
    await expect.poll(shown, { timeout: 20_000 }).toEqual({ displaying: true, lines: [[1, 2, 'Two']] })
    leaves.disconnect()
  })
})
