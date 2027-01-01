import type { PlayerMedia } from '../media'
import type { PlayerStore } from '../player'

import { useEffect, useRef } from 'react'

type VisibilityPlaybackOptions = {
  media: PlayerMedia | null
  player: PlayerStore
  pauseOnHidden: boolean
  autoPictureInPicture: boolean
  inWindow: boolean
  togglePictureInPicture: (() => void) | null
}

/**
 * Handles opt-in `visibilitychange` pause/resume and auto picture-in-picture when the tab hides during playback.
 */
export const useVisibilityPlayback = ({
  media,
  player,
  pauseOnHidden,
  autoPictureInPicture,
  inWindow,
  togglePictureInPicture,
}: VisibilityPlaybackOptions) => {
  const pausedByVisibilityRef = useRef<PlayerMedia | null>(null)
  const latestRef = useRef({ player, pauseOnHidden, autoPictureInPicture, inWindow, togglePictureInPicture })
  latestRef.current = { player, pauseOnHidden, autoPictureInPicture, inWindow, togglePictureInPicture }

  useEffect(() => {
    pausedByVisibilityRef.current = null
  }, [media, pauseOnHidden])

  useEffect(() => {
    if (!media || !autoPictureInPicture || !togglePictureInPicture) return
    const view = media instanceof Node ? media.ownerDocument?.defaultView : window
    const session = view?.navigator?.mediaSession
    if (!session || typeof session.setActionHandler !== 'function') return
    const onEnterPip = () => {
      const current = latestRef.current
      if (current.inWindow || view?.document?.pictureInPictureElement) return
      current.togglePictureInPicture?.()
    }
    const enterPipAction = 'enterpictureinpicture' as MediaSessionAction
    try {
      session.setActionHandler(enterPipAction, onEnterPip)
    } catch {
      return
    }
    return () => {
      try {
        session.setActionHandler(enterPipAction, null)
      } catch { /* Browser may refuse clearing an unsupported action handler. */ }
    }
  }, [media, autoPictureInPicture, togglePictureInPicture])

  useEffect(() => {
    if (!media || (!pauseOnHidden && !autoPictureInPicture)) return
    const doc = (media instanceof Node ? media.ownerDocument : undefined) ?? document
    const onPlay = () => {
      if (!doc.hidden && pausedByVisibilityRef.current === media) {
        pausedByVisibilityRef.current = null
      }
    }
    const onVisibility = () => {
      const current = latestRef.current
      const pipActive = current.inWindow || !!doc.pictureInPictureElement
      if (doc.hidden) {
        if (pipActive || media.paused || media.ended) return
        if (current.autoPictureInPicture && current.togglePictureInPicture) {
          current.togglePictureInPicture()
          return
        }
        if (current.pauseOnHidden) {
          pausedByVisibilityRef.current = media
          current.player.pause()
        }
      } else if (pausedByVisibilityRef.current === media) {
        pausedByVisibilityRef.current = null
        if (current.pauseOnHidden && media.paused && !media.ended) {
          void current.player.play().catch(() => {})
        }
      }
    }
    media.addEventListener('play', onPlay)
    doc.addEventListener('visibilitychange', onVisibility)
    return () => {
      media.removeEventListener('play', onPlay)
      doc.removeEventListener('visibilitychange', onVisibility)
    }
  }, [media, pauseOnHidden, autoPictureInPicture])
}
