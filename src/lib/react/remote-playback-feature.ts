import type { MediaRemotePlaybackState, RemotePlaybackConnectionState } from '@videojs/media'

import { definePlayerFeature } from '@videojs/core/dom'

type RemotePlaybackLike = EventTarget & {
  state?: RemotePlaybackConnectionState
  watchAvailability?: (callback: (available: boolean) => void) => Promise<number>
  cancelWatchAvailability?: (id?: number) => Promise<void>
  prompt: () => Promise<void>
}

type WebKitAirPlayEvent = Event & {
  availability?: string
}

type WebKitAirPlayLike = EventTarget & {
  webkitCurrentPlaybackTargetIsWireless?: boolean
  webkitShowPlaybackTargetPicker?: () => void
}

const noop = async () => {}

/**
 * Checks both the reflected property and content attribute so callers disabling remote playback
 * via either path (such as iOS ManagedMediaSource or decoded audio playback) are always honored.
 */
export const isRemotePlaybackDisabled = (media: unknown): boolean => {
  if (!media || typeof media !== 'object') return false
  if ((media as { disableRemotePlayback?: boolean }).disableRemotePlayback) return true
  return media instanceof Element && media.hasAttribute('disableremoteplayback')
}

const getW3CRemote = (media: unknown): RemotePlaybackLike | null => {
  if (!media || typeof media !== 'object') return null
  const remote = (media as { remote?: unknown }).remote
  if (!remote || typeof remote !== 'object') return null
  const candidate = remote as Partial<RemotePlaybackLike>
  if (typeof candidate.prompt !== 'function') return null
  if (typeof candidate.addEventListener !== 'function' || typeof candidate.removeEventListener !== 'function') return null
  return candidate as RemotePlaybackLike
}

const getWebKitAirPlay = (media: unknown): WebKitAirPlayLike | null => {
  if (!media || typeof media !== 'object') return null
  const candidate = media as Partial<WebKitAirPlayLike>
  if (typeof candidate.webkitShowPlaybackTargetPicker !== 'function') return null
  if (!('webkitCurrentPlaybackTargetIsWireless' in candidate)) return null
  if (typeof candidate.addEventListener !== 'function' || typeof candidate.removeEventListener !== 'function') return null
  return candidate as WebKitAirPlayLike
}

const errorNameOf = (err: unknown): string | undefined =>
  (err as { name?: string } | undefined)?.name

/**
 * Replaces `@videojs/core`'s built-in `remotePlaybackFeature` to:
 * 1. Honor `disableRemotePlayback` and `disableremoteplayback` before watching, inside callbacks,
 *    before prompting, and when the attribute toggles dynamically (iOS ManagedMediaSource).
 * 2. Always pass the numeric watcher ID to `cancelWatchAvailability(id)`.
 * 3. Invoke `prompt()` synchronously within the click's transient user activation turn.
 */
export const remotePlaybackFeature = definePlayerFeature<MediaRemotePlaybackState>({
  name: 'remotePlayback',
  state: (): MediaRemotePlaybackState => ({
    remotePlaybackState: 'disconnected',
    remotePlaybackAvailability: 'unsupported',
    toggleRemotePlayback: noop,
  }),
  attach({ target, signal, set }) {
    if (signal.aborted) {
      set({
        remotePlaybackState: 'disconnected',
        remotePlaybackAvailability: 'unsupported',
        toggleRemotePlayback: noop,
      })
      return
    }
    const { media } = target
    const w3cRemote = getW3CRemote(media)
    const airplay = w3cRemote ? null : getWebKitAirPlay(media)

    if (!w3cRemote && !airplay) {
      set({
        remotePlaybackState: 'disconnected',
        remotePlaybackAvailability: 'unsupported',
        toggleRemotePlayback: noop,
      })
      return
    }

    let sessionAbort: AbortController | null = null
    const stopWatching = () => {
      if (!sessionAbort) return
      const current = sessionAbort
      sessionAbort = null
      current.abort()
    }

    const handlePromptError = (err: unknown) => {
      if (signal.aborted) return
      const name = errorNameOf(err)
      if (name === 'InvalidStateError' || name === 'NotSupportedError') {
        set({ remotePlaybackAvailability: 'unavailable' })
      }
    }

    // Intentionally not `async` so prompt/picker runs synchronously in the user activation turn.
    const toggleRemotePlayback = (): Promise<void> => {
      if (signal.aborted || isRemotePlaybackDisabled(media)) {
        set({ remotePlaybackAvailability: 'unavailable', remotePlaybackState: 'disconnected' })
        return Promise.resolve()
      }
      if (w3cRemote) {
        try {
          return Promise.resolve(w3cRemote.prompt()).catch(handlePromptError)
        } catch (err) {
          handlePromptError(err)
          return Promise.resolve()
        }
      }
      if (airplay) {
        try {
          airplay.webkitShowPlaybackTargetPicker?.()
        } catch {}
      }
      return Promise.resolve()
    }

    set({ toggleRemotePlayback })

    const startWatching = () => {
      stopWatching()
      if (signal.aborted) return
      if (isRemotePlaybackDisabled(media)) {
        set({ remotePlaybackState: 'disconnected', remotePlaybackAvailability: 'unavailable' })
        return
      }

      const session = new AbortController()
      sessionAbort = session

      if (w3cRemote) {
        let stopped = false
        let watchId: number | undefined

        const cancelWatch = (id: number) => {
          try {
            void Promise.resolve(w3cRemote.cancelWatchAvailability?.(id)).catch(() => {})
          } catch {}
        }

        session.signal.addEventListener('abort', () => {
          stopped = true
          if (watchId !== undefined) {
            const id = watchId
            watchId = undefined
            cancelWatch(id)
          }
        }, { once: true })

        const syncState = () => {
          if (stopped) return
          if (isRemotePlaybackDisabled(media)) {
            set({ remotePlaybackState: 'disconnected', remotePlaybackAvailability: 'unavailable' })
            return
          }
          set({ remotePlaybackState: w3cRemote.state ?? 'disconnected' })
        }

        syncState()
        const listenerOptions = { signal: session.signal }
        w3cRemote.addEventListener('connecting', syncState, listenerOptions)
        w3cRemote.addEventListener('connect', syncState, listenerOptions)
        w3cRemote.addEventListener('disconnect', syncState, listenerOptions)

        if (typeof w3cRemote.watchAvailability === 'function') {
          set({ remotePlaybackAvailability: 'unavailable' })
          const handleWatchError = (err: unknown) => {
            if (stopped) return
            if (isRemotePlaybackDisabled(media)) {
              set({ remotePlaybackAvailability: 'unavailable', remotePlaybackState: 'disconnected' })
            } else if (errorNameOf(err) === 'NotSupportedError') {
              set({ remotePlaybackAvailability: 'available' })
            } else {
              set({ remotePlaybackAvailability: 'unavailable' })
            }
          }
          try {
            Promise.resolve(w3cRemote.watchAvailability((available) => {
              if (stopped) return
              if (isRemotePlaybackDisabled(media)) {
                set({ remotePlaybackAvailability: 'unavailable', remotePlaybackState: 'disconnected' })
                return
              }
              set({ remotePlaybackAvailability: available ? 'available' : 'unavailable' })
            })).then((id) => {
              if (stopped || isRemotePlaybackDisabled(media)) {
                if (typeof id === 'number') cancelWatch(id)
                if (!stopped) {
                  set({ remotePlaybackAvailability: 'unavailable', remotePlaybackState: 'disconnected' })
                }
                return
              }
              if (typeof id === 'number') watchId = id
            }).catch(handleWatchError)
          } catch (err) {
            handleWatchError(err)
          }
        } else {
          set({ remotePlaybackAvailability: 'available' })
        }
        return
      }

      if (airplay) {
        const syncConnection = () => {
          if (session.signal.aborted) return
          set({
            remotePlaybackState: isRemotePlaybackDisabled(media)
              ? 'disconnected'
              : airplay.webkitCurrentPlaybackTargetIsWireless ? 'connected' : 'disconnected',
          })
        }
        const syncAvailability = (event: Event) => {
          if (session.signal.aborted) return
          const available = !isRemotePlaybackDisabled(media)
            && (event as WebKitAirPlayEvent).availability === 'available'
          set({ remotePlaybackAvailability: available ? 'available' : 'unavailable' })
        }
        const listenerOptions = { signal: session.signal }
        airplay.addEventListener('webkitplaybacktargetavailabilitychanged', syncAvailability, listenerOptions)
        airplay.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', syncConnection, listenerOptions)
        set({ remotePlaybackAvailability: 'unavailable' })
        syncConnection()
      }
    }

    startWatching()

    let observer: MutationObserver | undefined
    if (media instanceof Element && typeof MutationObserver !== 'undefined') {
      let disabled = isRemotePlaybackDisabled(media)
      observer = new MutationObserver(() => {
        const next = isRemotePlaybackDisabled(media)
        if (next === disabled) return
        disabled = next
        startWatching()
      })
      observer.observe(media, { attributes: true, attributeFilter: ['disableremoteplayback'] })
    }

    signal.addEventListener('abort', () => {
      observer?.disconnect()
      stopWatching()
      set({
        remotePlaybackState: 'disconnected',
        remotePlaybackAvailability: 'unsupported',
        toggleRemotePlayback: noop,
      })
    }, { once: true })
  },
})
