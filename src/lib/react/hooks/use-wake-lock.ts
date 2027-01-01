import type { PlayerMedia } from '../media'

import { useEffect } from 'react'

type WakeLockSentinelLike = EventTarget & {
  released?: boolean
  release: () => Promise<void>
}

type WakeLockApi = {
  request: (type: 'screen') => Promise<WakeLockSentinelLike>
}

type WakeLockSlot = {
  disposed: boolean
  requesting: boolean
  requestSeq: number
  sentinel: WakeLockSentinelLike | null
  onRelease: (() => void) | null
  onResolved: (() => void) | null
}

const releaseWakeLock = (slot: WakeLockSlot) => {
  slot.requestSeq++
  const current = slot.sentinel
  const onRelease = slot.onRelease
  slot.sentinel = null
  slot.onRelease = null
  if (!current) return
  if (onRelease) current.removeEventListener('release', onRelease)
  void current.release().catch(() => {})
}

// Keep request callbacks outside useEffect so a never-settling wakeLock.request promise
// (e.g. inside a same-origin iframe in Chromium) cannot retain the media element in its closure context.
const requestWakeLock = (wakeLock: WakeLockApi, slot: WakeLockSlot) => {
  slot.requesting = true
  const seq = ++slot.requestSeq
  void wakeLock.request('screen').then(
    (next) => {
      slot.requesting = false
      if (slot.disposed || seq !== slot.requestSeq) {
        void next.release().catch(() => {})
        if (!slot.disposed) slot.onResolved?.()
        return
      }
      const onRelease = () => {
        if (slot.sentinel === next) {
          slot.sentinel = null
          slot.onRelease = null
        }
      }
      slot.sentinel = next
      slot.onRelease = onRelease
      next.addEventListener('release', onRelease, { once: true })
      slot.onResolved?.()
    },
    () => {
      slot.requesting = false
    },
  )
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

    const slot: WakeLockSlot = {
      disposed: false,
      requesting: false,
      requestSeq: 0,
      sentinel: null,
      onRelease: null,
      onResolved: null,
    }

    const sync = () => {
      const shouldHold = !slot.disposed && !media.paused && !media.ended && (!doc.hidden || inWindow)
      if (!shouldHold) {
        releaseWakeLock(slot)
        return
      }
      if (slot.sentinel || slot.requesting) return
      requestWakeLock(wakeLock, slot)
    }

    slot.onResolved = sync
    const events = ['play', 'playing', 'pause', 'ended'] as const
    for (const type of events) media.addEventListener(type, sync)
    doc.addEventListener('visibilitychange', sync)
    sync()

    return () => {
      slot.disposed = true
      slot.onResolved = null
      for (const type of events) media.removeEventListener(type, sync)
      doc.removeEventListener('visibilitychange', sync)
      releaseWakeLock(slot)
    }
  }, [media, enabled, inWindow])
}
