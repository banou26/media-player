import type { EmbeddedPlayerState, MountPackage } from '../../../src/lib/embed/dom'
import type { EmbeddedPlayerApi, EmbeddingApp } from '../../../src/lib/embed/protocol'
import type { MediaPlayerHandle } from '../../../src/lib/remote'

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { mountEmbeddedPlayer, PLAYER_PACKAGE, PLAYER_PROTOCOL, PLAYER_WIDGET } from '../../../src/lib/embed/dom'
import { mountPage } from './mount'

const PAGE = '/tests/lib/embed/frame.html'
const added: Element[] = []
afterEach(() => {
  for (const element of added.splice(0)) element.remove()
  document.head.querySelectorAll('style[data-media-player-embed]').forEach((el) => el.remove())
  localStorage.removeItem('player-settings')
})

const box = (parent: ParentNode = document.body) => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  parent.append(container)
  if (parent === document.body) added.push(container)
  return container
}

const makeFakeMount = () => {
  const attempts: {
    iframe: HTMLIFrameElement
    payload: EmbeddingApp
    signal: AbortSignal
    port: MessageChannel
    show: ReturnType<typeof vi.fn<EmbeddedPlayerApi['show']>>
    resolveClosed: () => void
  }[] = []
  const mount: MountPackage = async (uri, options) => {
    expect(uri).toBe(PLAYER_PACKAGE)
    expect(options.widget).toBe(PLAYER_WIDGET)
    expect(options.protocol).toBe(PLAYER_PROTOCOL)
    const port = new MessageChannel()
    const show = vi.fn<EmbeddedPlayerApi['show']>(async () => {})
    let resolveClosed!: () => void
    const closed = new Promise<void>((resolve) => { resolveClosed = resolve })
    attempts.push({
      iframe: options.iframe,
      payload: options.payload as EmbeddingApp,
      signal: options.signal,
      port,
      show,
      resolveClosed,
    })
    return { remote: { show }, port: port.port1, closed }
  }
  return { mount, attempts }
}

describe('mountEmbeddedPlayer', () => {
  it('injects styles once per document head and once per ShadowRoot', () => {
    const { mount } = makeFakeMount()
    const first = mountEmbeddedPlayer(box(), { mount, video: 1 })
    const second = mountEmbeddedPlayer(box(), { mount, video: 2 })
    expect(document.head.querySelectorAll('style[data-media-player-embed]')).toHaveLength(1)

    const host = document.createElement('div')
    document.body.append(host)
    added.push(host)
    const shadow = host.attachShadow({ mode: 'open' })
    const inShadow1 = mountEmbeddedPlayer(box(shadow), { mount, video: 3 })
    const inShadow2 = mountEmbeddedPlayer(box(shadow), { mount, video: 4 })
    expect(shadow.querySelectorAll('style[data-media-player-embed]')).toHaveLength(1)

    first.destroy()
    second.destroy()
    inShadow1.destroy()
    inShadow2.destroy()
  })

  it('diffs options, resets on video change, validates payload.call, and handles Escape in a modal dialog', async () => {
    const { mount, attempts } = makeFakeMount()
    const states: EmbeddedPlayerState[] = []
    const players: (MediaPlayerHandle | null)[] = []
    const dialog = document.createElement('dialog')
    const requestClose = vi.fn()
    dialog.requestClose = requestClose
    document.body.append(dialog)
    added.push(dialog)
    dialog.showModal()

    const container = box(dialog)
    const buf = new Uint8Array([1, 2, 3]).buffer
    const read = vi.fn(async () => buf)
    const next = vi.fn(() => ({ ignored: true }))
    const controller = mountEmbeddedPlayer(container, {
      mount,
      video: 1,
      title: 'One',
      read,
      episodeNavigation: { next: { title: 'Two', request: next } },
      onPlayer: (player) => players.push(player),
      onStateChange: (state) => states.push(state),
    })

    await expect.poll(() => attempts.length).toBe(1)
    await expect.poll(() => controller.state).toBe('open')
    expect(states).toEqual(['open'])
    expect(players).toHaveLength(1)
    const attempt = attempts[0]!
    expect(attempt.show).toHaveBeenCalledTimes(1)

    // Calling stale video rejects.
    await expect(attempt.payload.call(99, 'read', [])).rejects.toThrow('Another video is playing')
    // ArrayBuffer passes through; non-ArrayBuffer/string is stripped.
    expect(await attempt.payload.call(1, 'read', [])).toBe(buf)
    expect(await attempt.payload.call(1, 'episodeNavigation.next.request', [])).toBeUndefined()
    expect(next).toHaveBeenCalledTimes(1)

    // Unused Escape triggers modal dialog.requestClose().
    attempt.payload.key({ key: 'Escape', code: 'Escape' })
    expect(requestClose).toHaveBeenCalledTimes(1)

    // Changing only title sends only title; removing episodeNavigation sends undefined for it.
    controller.update({ video: 1, title: 'One Updated', read })
    expect(attempt.show).toHaveBeenCalledTimes(2)
    expect(attempt.show.mock.calls[1]).toEqual([1, [
      ['title', 'One Updated', []],
      ['episodeNavigation', undefined, []],
    ]])
    expect(attempt.iframe.title).toBe('One Updated')

    // Changing video resets the sent map.
    controller.update({ video: 2, title: 'Two', read })
    expect(attempt.show).toHaveBeenCalledTimes(3)
    expect(attempt.show.mock.calls[2]).toEqual([2, [
      ['read', undefined, ['read']],
      ['title', 'Two', []],
    ]])

    // destroy() emits onPlayer(null) once and is idempotent.
    controller.destroy()
    controller.destroy()
    expect(players[1]).toBeNull()
    expect(players).toHaveLength(2)
    expect(container.querySelector('[data-media-player-embed-root]')).toBeNull()
  })

  it('reconnects once in a fresh iframe, then transitions to failed and reports onPlayer(null) once per open', async () => {
    const { mount, attempts } = makeFakeMount()
    const states: EmbeddedPlayerState[] = []
    const players: (MediaPlayerHandle | null)[] = []
    const container = box()
    const controller = mountEmbeddedPlayer(container, {
      mount,
      video: 1,
      title: 'Retry',
      onPlayer: (player) => players.push(player),
      onStateChange: (state) => states.push(state),
    })

    await expect.poll(() => attempts.length).toBe(1)
    await expect.poll(() => controller.state).toBe('open')
    const firstFrame = attempts[0]!.iframe
    attempts[0]!.resolveClosed()

    await expect.poll(() => attempts.length).toBe(2)
    const secondFrame = attempts[1]!.iframe
    expect(secondFrame).not.toBe(firstFrame)
    expect(firstFrame.isConnected).toBe(false)
    await expect.poll(() => controller.state).toBe('open')

    attempts[1]!.resolveClosed()
    await expect.poll(() => controller.state).toBe('failed')
    expect(container.querySelector('[data-media-player-embed-root]')).toBeNull()
    expect(states).toEqual(['open', 'opening', 'open', 'failed'])
    controller.destroy()
    expect(players.filter((player) => player === null)).toHaveLength(2)
    expect(players).toHaveLength(4)
  })

  it('times out after 12 seconds and removes the wrapper', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const mount: MountPackage = (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
      const states: EmbeddedPlayerState[] = []
      const container = box()
      const controller = mountEmbeddedPlayer(container, {
        mount,
        video: 1,
        onStateChange: (state) => states.push(state),
      })
      await vi.advanceTimersByTimeAsync(11_000)
      expect(container.querySelector('iframe')).not.toBeNull()
      await vi.advanceTimersByTimeAsync(1_000)
      await expect.poll(() => controller.state).toBe('failed')
      expect(container.querySelector('[data-media-player-embed-root]')).toBeNull()
      expect(states).toEqual(['failed'])
    } finally {
      vi.useRealTimers()
      warn.mockRestore()
    }
  })

  it('plays, updates, and destroys a real embedded frame without React', async () => {
    const bytes = await (await fetch('/languages.mkv')).arrayBuffer()
    const container = box()
    let player: MediaPlayerHandle | null = null
    const controller = mountEmbeddedPlayer(container, {
      mount: mountPage(PAGE),
      video: 1,
      size: bytes.byteLength,
      read: async (offset, size) => bytes.slice(offset, offset + size),
      title: 'DOM One',
      onPlayer: (opened) => { player = opened },
    })

    await expect.poll(() => player, { timeout: 30_000 }).toBeTruthy()
    await expect.poll(() => player!.duration, { timeout: 30_000 }).toBeGreaterThan(5)
    const frame = container.querySelector('iframe')!
    expect(frame.contentDocument!.body.textContent).toContain('DOM One')

    controller.update({ video: 2, blob: await (await fetch('/test-video.mp4')).blob(), title: 'DOM Two' })
    await expect.poll(() => frame.contentDocument!.body.textContent, { timeout: 30_000 }).toContain('DOM Two')
    await expect.poll(() => player!.duration, { timeout: 30_000 }).toBeLessThan(6)

    controller.destroy()
    expect(player).toBeNull()
    expect(container.querySelector('iframe')).toBeNull()
  }, 60_000)
})
