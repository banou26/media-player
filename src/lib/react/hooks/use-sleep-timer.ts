import type { PlayerMedia } from '../media'

import { useEffect, useRef } from 'react'

/** When to stop for the night: a wall clock time in ms, or the end of the episode that is playing. */
export type SleepTimer = number | 'episode'

/** How long the next episode may take to load. */
const NEXT_EPISODE_MS = 60_000

/**
 * Carries out `sleepTimer`, and calls `onOver` once it is over. A time pauses `media` as it passes, or keeps it from
 * starting. The end of an episode is the host's to act on, so that is over once the ended media moves on.
 */
export const useSleepTimer = (media: PlayerMedia | null, sleepTimer: SleepTimer | null | undefined, onOver: () => void) => {
  const latest = useRef({ sleepTimer, onOver })
  latest.current = { sleepTimer, onOver }

  useEffect(() => {
    if (!media || typeof sleepTimer !== 'number') return
    const check = () => {
      const late = Date.now() - sleepTimer
      // Ended, the next episode may be on its way, and its player has to find that the time has passed.
      if (late < 0 || (media.ended && late < NEXT_EPISODE_MS)) return
      stop()
      media.pause()
      latest.current.onOver()
    }
    const stop = () => {
      clearInterval(timer)
      media.removeEventListener('timeupdate', check)
    }
    // A hidden tab slows its timers down, and a computer that slept wakes up with them late.
    const timer = setInterval(check, 1_000)
    media.addEventListener('timeupdate', check)
    check()
    return stop
  }, [media, sleepTimer])

  useEffect(() => {
    if (!media) return
    let ended = !!media.ended
    const end = () => { ended = true }
    const moveOn = () => {
      if (ended && latest.current.sleepTimer === 'episode') latest.current.onOver()
      ended = false
    }
    media.addEventListener('ended', end)
    media.addEventListener('play', moveOn)
    media.addEventListener('emptied', moveOn)
    return () => {
      media.removeEventListener('ended', end)
      media.removeEventListener('play', moveOn)
      media.removeEventListener('emptied', moveOn)
      moveOn()
    }
  }, [media])
}
