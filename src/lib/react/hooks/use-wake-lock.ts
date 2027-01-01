import type { PlayerMedia } from '../media'

import { useEffect } from 'react'

type WakeLockSentinelLike = EventTarget & {
  released?: boolean
  release: () => Promise<void>
}

type WakeLockApi = {
  request: (type: 'screen') => Promise<WakeLockSentinelLike>
}

/**
 * Keeps the screen awake via the Screen Wake Lock API while media plays in a visible document or PiP window.
 */
export const useWakeLock = (media: PlayerMedia | null, enabled: boolean, inWindow: boolean) => {
  useEffect(() => {
    if (!enabled || !media) return
    const doc = (media instanceof Node ? media.ownerDocument : undefined) ?? document
    const wakeLock = (doc.defaultView?.navigator as (Navigator & { wakeLock?: WakeLockApi }) | undefined)?.wakeLock
    if (!wakeLock || typeof wakeLock.request !== 'function') return

    let disposed = false
    let sentinel: WakeLockSentinelLike | null = null
    let requesting = false
    let requestSeq = 0

    const onSentinelRelease = () => {
      sentinel = null
    }

    const release = () => {
      requestSeq++
      const current = sentinel
      sentinel = null
      if (!current) return
      current.removeEventListener('release', onSentinelRelease)
      void current.release().catch(() => {})
    }

    const sync = () => {
      const shouldHold = !disposed && !media.paused && !media.ended && (!doc.hidden || inWindow)
      if (!shouldHold) {
        release()
        return
      }
      if (sentinel || requesting) return
      requesting = true
      const seq = ++requestSeq
      void wakeLock.request('screen').then(
        (next) => {
          requesting = false
          const stillWanted = !disposed && seq === requestSeq && !media.paused && !media.ended && (!doc.hidden || inWindow)
          if (!stillWanted) {
            void next.release().catch(() => {})
            if (!disposed && !media.paused && !media.ended && (!doc.hidden || inWindow)) sync()
            return
          }
          sentinel = next
          next.addEventListener('release', onSentinelRelease, { once: true })
        },
        () => {
          requesting = false
        },
      )
    }

    const events = ['play', 'playing', 'pause', 'ended'] as const
    for (const type of events) media.addEventListener(type, sync)
    doc.addEventListener('visibilitychange', sync)
    sync()

    return () => {
      disposed = true
      for (const type of events) media.removeEventListener(type, sync)
      doc.removeEventListener('visibilitychange', sync)
      release()
    }
  }, [media, enabled, inWindow])
}
