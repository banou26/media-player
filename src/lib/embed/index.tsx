/// <reference types="@emotion/react/types/css-prop" />
import type { ReactNode } from 'react'
import type { Remote } from 'osra'
import type { MediaPlayerHandle } from '../remote'
import type { EmbeddedKey, EmbeddedOptions, EmbeddedPlayerApi, EmbeddingApp } from './protocol'

import { useEffect, useRef, useState } from 'react'
import { css, keyframes } from '@emotion/react'

import { mediaPlayer } from '../remote'
import { keyOf, OPTION_NAMES, pack, PLAYER_PACKAGE, PLAYER_PROTOCOL, PLAYER_WIDGET, placeOf, valueAt } from './protocol'

export type { EmbeddedOptions, EmbeddedThumbnail } from './protocol'

/** `packages.mount` of the app's own `@fkn/lib`, version 0.9.100 or later. */
export type MountPackage = (uri: string, options: {
  iframe: HTMLIFrameElement, widget: string, protocol: string, payload: unknown, signal: AbortSignal
}) => Promise<{ remote: unknown, port: MessagePort, closed: Promise<void> }>

export type EmbeddedPlayerProps = EmbeddedOptions & {
  mount: MountPackage
  /** Which video this is. Another one opens in the same player, which keeps its full screen and its sound. */
  video: string | number
  /** Shown in its place when the player does not open: offline, refused, or an FKN too old for it. */
  fallback?: ReactNode
  /** The player, to read and drive as a media (see `@banou/media-player/remote`), then null once it is gone. */
  onPlayer?: (player: MediaPlayerHandle | null) => void
}

/** What a player opened anew goes on from, in place of what the app asked for. */
type Resume = Pick<EmbeddedOptions, 'startAt' | 'autoplay'>

/** Past this the app shows its own player. FKN puts no limit on a mount that waits for the person, who may not see it. */
const OPEN_MS = 12_000
const ALLOW = 'autoplay; fullscreen; picture-in-picture; encrypted-media; speaker-selection; microphone; clipboard-write; screen-wake-lock; cross-origin-isolated'

const turn = keyframes`to { rotate: 1turn }`
const style = css`
  position: relative;
  width: 100%;
  height: 100%;
  background: #000;

  > iframe {
    display: block;
    width: 100%;
    height: 100%;
    border: 0;
  }

  /* only once it is worth a sign, since a player opened before is there in a moment */
  &[data-opening]::after {
    content: '';
    position: absolute;
    inset: 0;
    width: 40px;
    height: 40px;
    margin: auto;
    border: 3px solid #fff3;
    border-top-color: #fff;
    border-radius: 50%;
    animation: ${turn} 0.8s linear infinite, ${keyframes`from { opacity: 0 }`} 0.4s 0.4s backwards;
  }
`

/**
 * The viewer's own player, as FKN runs `npm:@banou/media-player` for them in a frame of its own: their subtitle look,
 * languages and sound, kept in their FKN account, win over what the app asks for. Takes the options of `MediaPlayer`
 * that can cross to another page, and fills its parent.
 *
 * The page's `frame-src` has to allow `https://*.sdbx.app`. Keep it mounted from one video to the next, since opening it
 * takes a moment and FKN tells the viewer each time.
 */
export const EmbeddedPlayer = ({ mount, video, fallback = null, onPlayer, ...options }: EmbeddedPlayerProps) => {
  const frame = useRef<HTMLIFrameElement>(null)
  const [state, setState] = useState<'opening' | 'open' | 'failed'>('opening')
  // FKN updates its pages under the player, which then opens once more where it was. In a frame of its own, since another
  // address in the same one would add to the app's history.
  const [left, setLeft] = useState<{ number: number, resume?: Resume }>()
  const latest = useRef({ video, options, number: 1 })
  if (latest.current.video !== video) latest.current = { video, options, number: latest.current.number + 1 }
  latest.current.options = options
  const app = useRef({ mount, onPlayer })
  app.current = { mount, onPlayer }
  const link = useRef<{ api: Remote<EmbeddedPlayerApi>, number: number, sent: Map<string, string>, resume?: Resume }>(undefined)

  const show = () => {
    const open = link.current
    if (!open) return
    const { number } = latest.current
    if (open.number !== number) Object.assign(open, { number, sent: new Map(), resume: undefined })
    const options: EmbeddedOptions = { ...latest.current.options, ...open.resume }
    const changed = OPTION_NAMES.map((name) => pack(name, options[name]))
      .filter((option) => {
        const key = keyOf(option)
        const known = open.sent.get(option[0]) ?? keyOf([option[0], undefined, []])
        open.sent.set(option[0], key)
        return key !== known
      })
    if (changed.length) void open.api.show(number, changed).catch((cause: unknown) => {
      if (link.current === open) console.warn('[media-player] an option could not cross to the viewer\'s player', cause)
    })
  }
  useEffect(show)

  useEffect(() => {
    let unmounted = false
    const session = new AbortController()
    const { signal } = session
    const payload: EmbeddingApp = {
      call: async (number, path, args) => {
        const { options, number: current } = latest.current
        if (number !== current) throw new Error('Another video is playing')
        const { owner, last } = placeOf(options, path)
        if (typeof valueAt(owner, last) !== 'function') return
        const answer = await (owner as Record<string, (...args: unknown[]) => unknown>)[last]!(...args)
        // What `read` and a subtitle's `load` answer, copied, since the app may keep its buffer for the next read. Nothing
        // else is waited for, and it may not be able to cross.
        return answer instanceof ArrayBuffer || typeof answer === 'string' ? answer : undefined
      },
      key: (key: EmbeddedKey) => {
        const unused = frame.current?.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true }))
        // which the browser itself does only for a key pressed on this page
        if (unused && key.key === 'Escape') frame.current?.closest<HTMLDialogElement>('dialog:modal')?.requestClose?.()
      },
    }
    const open = async () => {
      const late = setTimeout(() => session.abort(), OPEN_MS)
      const { remote, port, closed } = await app.current.mount(PLAYER_PACKAGE, {
        iframe: frame.current!, widget: PLAYER_WIDGET, protocol: PLAYER_PROTOCOL, payload, signal,
      }).finally(() => clearTimeout(late))
      if (unmounted) return
      const player = mediaPlayer(port, { signal })
      const { number } = latest.current
      const opened = { api: remote as Remote<EmbeddedPlayerApi>, number, sent: new Map(), resume: left?.number === number ? left.resume : undefined }
      link.current = opened
      setState('open')
      show()
      app.current.onPlayer?.(player)
      await closed
      const { duration, currentTime: startAt, paused } = player
      link.current = undefined
      session.abort()
      app.current.onPlayer?.(null)
      if (unmounted) return
      setState(left ? 'failed' : 'opening')
      if (!left) setLeft({ number: opened.number, resume: duration ? { startAt, autoplay: !paused } : undefined })
    }
    void open().catch((cause: unknown) => {
      if (unmounted) return
      console.warn('[media-player] the viewer\'s player did not open', cause)
      setState('failed')
    })
    return () => {
      unmounted = true
      session.abort()
    }
  }, [left])

  if (state === 'failed') return fallback
  return (
    <div css={style} data-opening={state === 'opening' ? '' : undefined}>
      {/* a press on it would take the keys from the app, and nothing in there hands them back yet */}
      <iframe
        key={left ? 'again' : 'first'} ref={frame} title={options.title ?? 'Video'} allow={ALLOW} referrerPolicy='origin'
        inert={state !== 'open'} style={{ opacity: state === 'open' ? 1 : 0 }}
      />
    </div>
  )
}
