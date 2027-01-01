import type { Remote } from 'osra'
import type { MediaPlayerHandle } from '../remote'
import type { EmbeddedKey, EmbeddedOptions, EmbeddedPlayerApi, EmbeddingApp } from './protocol'

import { mediaPlayer } from '../remote'
import { keyOf, OPTION_NAMES, pack, PLAYER_PACKAGE, PLAYER_PROTOCOL, PLAYER_WIDGET, placeOf, valueAt } from './protocol'

export { PLAYER_PACKAGE, PLAYER_PROTOCOL, PLAYER_WIDGET }
export type { EmbeddedOptions, EmbeddedThumbnail } from './protocol'

/** `packages.mount` of the app's own `@fkn/lib`, version 0.9.100 or later. */
export type MountPackage = (uri: string, options: {
  iframe: HTMLIFrameElement, widget: string, protocol: string, payload: unknown, signal: AbortSignal
}) => Promise<{ remote: unknown, port: MessagePort, closed: Promise<void> }>

/** `packages.prepareWidget` of the app's own `@fkn/lib`. */
export type PrepareWidget = (uri: string, options: {
  widget: string, protocol: string, signal?: AbortSignal
}) => Promise<unknown>

export type EmbeddedPlayerState = 'opening' | 'open' | 'failed'

export type EmbeddedPlayerMountOptions = EmbeddedOptions & {
  mount: MountPackage
  /** Which video this is. Another one opens in the same player, which keeps its full screen and its sound. */
  video: string | number
  /** The player, to read and drive as a media (see `@banou/media-player/remote`), then null once it is gone. */
  onPlayer?: (player: MediaPlayerHandle | null) => void
  onStateChange?: (state: EmbeddedPlayerState) => void
}

export type EmbeddedPlayerUpdateOptions = EmbeddedOptions & {
  mount?: MountPackage
  video: string | number
  onPlayer?: (player: MediaPlayerHandle | null) => void
  onStateChange?: (state: EmbeddedPlayerState) => void
}

export type EmbeddedPlayerController = {
  readonly state: EmbeddedPlayerState
  update: (next: EmbeddedPlayerUpdateOptions) => void
  destroy: () => void
}

/** What a player opened anew goes on from, in place of what the app asked for. */
type Resume = Pick<EmbeddedOptions, 'startAt' | 'autoplay'>

/** Past this the app shows its own player. FKN puts no limit on a mount that waits for the person, who may not see it. */
const OPEN_MS = 12_000
const ALLOW = 'autoplay; fullscreen; picture-in-picture; encrypted-media; speaker-selection; microphone; clipboard-write; screen-wake-lock; cross-origin-isolated'

const STYLE_ATTR = 'data-media-player-embed'
const EMBED_CSS = `
@keyframes media-player-embed-turn { to { rotate: 1turn; } }
@keyframes media-player-embed-show { from { opacity: 0; } }
[data-media-player-embed-root] { position: relative; width: 100%; height: 100%; background: #000; }
[data-media-player-embed-root] > iframe { display: block; width: 100%; height: 100%; border: 0; }
[data-media-player-embed-root][data-opening]::after { content: ''; position: absolute; inset: 0; width: 40px; height: 40px; margin: auto; border: 3px solid #fff3; border-top-color: #fff; border-radius: 50%; animation: media-player-embed-turn 0.8s linear infinite, media-player-embed-show 0.4s 0.4s backwards; }
`

const ensureStyles = (container: HTMLElement) => {
  const rootNode = container.getRootNode()
  const styleHost = rootNode instanceof ShadowRoot ? rootNode : container.ownerDocument.head
  if (!styleHost || styleHost.querySelector(`style[${STYLE_ATTR}]`)) return
  const style = container.ownerDocument.createElement('style')
  style.setAttribute(STYLE_ATTR, '')
  style.textContent = EMBED_CSS
  styleHost.append(style)
}

/** Prepares the hosted player widget using the shared package, widget, and protocol identifiers. */
export const prepareEmbeddedPlayer = <R>(
  prepareWidget: (uri: string, options: { widget: string, protocol: string, signal?: AbortSignal }) => R,
  options?: { signal?: AbortSignal },
): R => prepareWidget(PLAYER_PACKAGE, {
  widget: PLAYER_WIDGET,
  protocol: PLAYER_PROTOCOL,
  ...(options?.signal ? { signal: options.signal } : {}),
})

/**
 * Opens the viewer's own player inside `container` without requiring a UI framework.
 * Reconnects once inside a fresh iframe when FKN replaces the hosted page, then reports `'failed'`.
 */
export const mountEmbeddedPlayer = (
  container: HTMLElement,
  initial: EmbeddedPlayerMountOptions,
): EmbeddedPlayerController => {
  ensureStyles(container)
  const doc = container.ownerDocument
  const wrapper = doc.createElement('div')
  wrapper.dataset.mediaPlayerEmbedRoot = ''
  wrapper.dataset.opening = ''
  container.append(wrapper)

  const { mount, video, onPlayer, onStateChange, ...options } = initial
  const app = { mount, onPlayer, onStateChange }
  let latest: { video: string | number, options: EmbeddedOptions, number: number } = { video, options, number: 1 }
  let state: EmbeddedPlayerState = 'opening'
  let destroyed = false
  let retried = false
  let reportedOpen = false
  let pendingResume: { number: number, resume?: Resume } | undefined
  let session: AbortController | undefined
  let frame: HTMLIFrameElement | undefined
  let link: { api: Remote<EmbeddedPlayerApi>, number: number, sent: Map<string, string>, resume?: Resume } | undefined

  const setState = (next: EmbeddedPlayerState) => {
    if (state === next) return
    state = next
    if (next === 'opening') wrapper.dataset.opening = ''
    else delete wrapper.dataset.opening
    if (frame) {
      frame.inert = next !== 'open'
      frame.style.opacity = next === 'open' ? '1' : '0'
    }
    if (next === 'failed') {
      wrapper.remove()
      frame = undefined
    }
    app.onStateChange?.(next)
  }

  const notifyClosed = () => {
    if (!reportedOpen) return
    reportedOpen = false
    app.onPlayer?.(null)
  }

  const show = () => {
    const open = link
    if (!open) return
    const { number } = latest
    if (open.number !== number) Object.assign(open, { number, sent: new Map(), resume: undefined })
    const merged: EmbeddedOptions = { ...latest.options, ...open.resume }
    const changed = OPTION_NAMES.map((name) => pack(name, merged[name]))
      .filter((option) => {
        const key = keyOf(option)
        const known = open.sent.get(option[0]) ?? keyOf([option[0], undefined, []])
        open.sent.set(option[0], key)
        return key !== known
      })
    if (changed.length) {
      void open.api.show(number, changed).catch((cause: unknown) => {
        if (link === open) console.warn('[media-player] an option could not cross to the viewer\'s player', cause)
      })
    }
  }

  const openAttempt = () => {
    const iframe = doc.createElement('iframe')
    iframe.title = typeof latest.options.title === 'string' ? latest.options.title : 'Video'
    iframe.allow = ALLOW
    iframe.referrerPolicy = 'origin'
    // A press on it would take the keys from the app, and nothing in there hands them back yet.
    iframe.inert = true
    iframe.style.opacity = '0'
    frame = iframe
    wrapper.append(iframe)

    const current = new AbortController()
    session = current
    const { signal } = current
    const payload: EmbeddingApp = {
      call: async (number, path, args) => {
        if (number !== latest.number) throw new Error('Another video is playing')
        const { owner, last } = placeOf(latest.options, path)
        if (typeof valueAt(owner, last) !== 'function') return
        const answer = await (owner as Record<string, (...args: unknown[]) => unknown>)[last]!(...args)
        // What `read` and a subtitle's `load` answer, copied, since the app may keep its buffer for the next read. Nothing
        // else is waited for, and it may not be able to cross.
        return answer instanceof ArrayBuffer || typeof answer === 'string' ? answer : undefined
      },
      key: (key: EmbeddedKey) => {
        if (frame !== iframe) return
        const unused = iframe.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true }))
        // Which the browser itself does only for a key pressed on this page.
        if (unused && key.key === 'Escape') iframe.closest<HTMLDialogElement>('dialog:modal')?.requestClose?.()
      },
    }

    const open = async () => {
      const late = setTimeout(() => current.abort(), OPEN_MS)
      const { remote, port, closed } = await app.mount(PLAYER_PACKAGE, {
        iframe, widget: PLAYER_WIDGET, protocol: PLAYER_PROTOCOL, payload, signal,
      }).finally(() => clearTimeout(late))
      if (destroyed || signal.aborted) return
      const player = mediaPlayer(port, { signal })
      const { number } = latest
      const opened = {
        api: remote as Remote<EmbeddedPlayerApi>,
        number,
        sent: new Map<string, string>(),
        resume: pendingResume?.number === number ? pendingResume.resume : undefined,
      }
      link = opened
      setState('open')
      show()
      reportedOpen = true
      app.onPlayer?.(player)
      await closed
      const { duration, currentTime: startAt, paused } = player
      link = undefined
      current.abort()
      notifyClosed()
      if (destroyed) return
      iframe.remove()
      if (frame === iframe) frame = undefined
      if (!retried) {
        retried = true
        pendingResume = { number: opened.number, resume: duration ? { startAt, autoplay: !paused } : undefined }
        setState('opening')
        openAttempt()
      } else {
        setState('failed')
      }
    }

    void open().catch((cause: unknown) => {
      if (destroyed) return
      console.warn('[media-player] the viewer\'s player did not open', cause)
      setState('failed')
    })
  }

  openAttempt()

  return {
    get state() { return state },
    update(next: EmbeddedPlayerUpdateOptions) {
      if (destroyed) return
      const { mount: nextMount, video: nextVideo, onPlayer: nextOnPlayer, onStateChange: nextOnStateChange, ...nextOptions } = next
      if (nextMount !== undefined) app.mount = nextMount
      if ('onPlayer' in next) app.onPlayer = nextOnPlayer
      if ('onStateChange' in next) app.onStateChange = nextOnStateChange
      if (latest.video !== nextVideo) latest = { video: nextVideo, options: nextOptions, number: latest.number + 1 }
      else latest.options = nextOptions
      if (frame) frame.title = typeof nextOptions.title === 'string' ? nextOptions.title : 'Video'
      show()
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      link = undefined
      session?.abort()
      session = undefined
      notifyClosed()
      wrapper.remove()
      frame = undefined
    },
  }
}
