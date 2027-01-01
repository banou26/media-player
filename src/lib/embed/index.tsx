import type { ReactNode } from 'react'
import type { MediaPlayerHandle } from '../remote'
import type { EmbeddedOptions, EmbeddedPlayerController, EmbeddedPlayerState, MountPackage } from './dom'

import { createElement, useEffect, useRef, useState } from 'react'

import { mountEmbeddedPlayer } from './dom'

export { mountEmbeddedPlayer, PLAYER_PACKAGE, PLAYER_PROTOCOL, PLAYER_WIDGET, prepareEmbeddedPlayer } from './dom'
export type {
  EmbeddedOptions,
  EmbeddedPlayerController,
  EmbeddedPlayerMountOptions,
  EmbeddedPlayerState,
  EmbeddedPlayerUpdateOptions,
  EmbeddedThumbnail,
  MountPackage,
  PrepareWidget,
} from './dom'

export type EmbeddedPlayerProps = EmbeddedOptions & {
  mount: MountPackage
  /** Which video this is. Another one opens in the same player, which keeps its full screen and its sound. */
  video: string | number
  /** Shown in its place when the player does not open: offline, refused, or an FKN too old for it. */
  fallback?: ReactNode
  /** The player, to read and drive as a media (see `@banou/media-player/remote`), then null once it is gone. */
  onPlayer?: (player: MediaPlayerHandle | null) => void
}

/**
 * The viewer's own player, as FKN runs `npm:@banou/media-player` for them in a frame of its own: their subtitle look,
 * languages and sound, kept in their FKN account, win over what the app asks for. Takes the options of `MediaPlayer`
 * that can cross to another page, and fills its parent.
 *
 * The page's `frame-src` has to allow `https://*.sdbx.app`. Keep it mounted from one video to the next, since opening it
 * takes a moment and FKN tells the viewer each time.
 */
export const EmbeddedPlayer = ({ mount, video, fallback = null, onPlayer, ...options }: EmbeddedPlayerProps) => {
  const host = useRef<HTMLDivElement>(null)
  const controller = useRef<EmbeddedPlayerController | undefined>(undefined)
  const [state, setState] = useState<EmbeddedPlayerState>('opening')
  const latest = useRef({ mount, video, onPlayer, options })
  latest.current = { mount, video, onPlayer, options }

  useEffect(() => {
    const container = host.current
    if (!container) return
    const mounted = mountEmbeddedPlayer(container, {
      ...latest.current.options,
      mount: latest.current.mount,
      video: latest.current.video,
      onPlayer: latest.current.onPlayer,
      onStateChange: setState,
    })
    controller.current = mounted
    return () => {
      mounted.destroy()
      if (controller.current === mounted) controller.current = undefined
    }
  }, [])

  useEffect(() => {
    controller.current?.update({ ...options, mount, video, onPlayer, onStateChange: setState })
  })

  if (state === 'failed') return fallback
  return createElement('div', { ref: host, style: { width: '100%', height: '100%' } })
}
