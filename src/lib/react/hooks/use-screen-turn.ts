import type { PlayerMedia } from '../media'

import { useEffect } from 'react'

import { shownSize } from '../../engine/picture'

/** Turns a phone to a wide picture that fills its screen, also where its rotation is locked. A computer and an iPhone cannot. */
export const useScreenTurn = (media: PlayerMedia | HTMLVideoElement | null, fullscreen: boolean) => {
  useEffect(() => {
    if (!media || !fullscreen) return
    const turn = () => {
      const orientation: ScreenOrientation & { lock?: (to: 'landscape') => Promise<void> } | undefined = screen.orientation
      const { width, height } = shownSize(media as HTMLVideoElement)
      if (width > height) orientation?.lock?.('landscape').catch(() => {})
      // not before the size is known: what comes next in a list may be wide too
      else if (width) orientation?.unlock()
    }
    turn()
    media.addEventListener('resize', turn)
    return () => media.removeEventListener('resize', turn)
  }, [media, fullscreen])
}
