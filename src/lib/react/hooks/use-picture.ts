import type { PictureControl } from '../source-feature'

import { useEffect, useLayoutEffect, useMemo, useState } from 'react'

import { pictureChange, pictures, pictureTransform } from '../../engine/picture'
import { videoSize } from '../../engine/video-surface'

const STRAIGHT = { turn: 0, mirror: false, fill: false }

/**
 * Shows the picture of `video` turned, mirrored and filling the player as the viewer asks, until `media` is another one.
 * null without a video.
 *
 * The transform is on the picture's own elements (`data-picture` in chrome.tsx) and changes no layout, so the subtitles,
 * which are laid out by the video's box, stay as they are.
 */
export const usePicture = (video: HTMLVideoElement | null, media: unknown, view: Window | null): PictureControl | null => {
  const [{ turn, mirror, fill }, setPicture] = useState(STRAIGHT)
  useEffect(() => setPicture(STRAIGHT), [media])
  const changed = turn > 0 || mirror || fill

  useLayoutEffect(() => {
    if (!video) return
    if (!changed) {
      if (pictures.delete(video)) video.dispatchEvent(new Event(pictureChange))
      return
    }
    const picture = { turn, mirror, fill }
    // The mark is on the video itself, since its page may move it or have another beside it. The transform is on the
    // player's own box, where the canvases that take the video's place inherit it.
    const surface = video.closest<HTMLElement>('.video')
    const show = () => {
      if (!videoSize(video).width) return
      surface?.style.setProperty('--mp-picture', pictureTransform(video, picture))
      video.dispatchEvent(new Event(pictureChange))
    }
    pictures.set(video, picture)
    video.dataset.picture = ''
    // reports the box it finds as well, before the next paint
    const observer = new (view as Window & typeof globalThis).ResizeObserver(show)
    observer.observe(video)
    video.addEventListener('resize', show)
    return () => {
      observer.disconnect()
      video.removeEventListener('resize', show)
      surface?.style.removeProperty('--mp-picture')
      delete video.dataset.picture
    }
  }, [video, turn, mirror, fill, changed, view])

  return useMemo(() => video && {
    turn,
    mirror,
    fill,
    rotate: () => setPicture((picture) => ({ ...picture, turn: (picture.turn + 90) % 360 })),
    // on screen, so the top of a picture on its side points the other way after it
    toggleMirror: () => setPicture((picture) => ({ ...picture, mirror: !picture.mirror, turn: (360 - picture.turn) % 360 })),
    setFill: (fill) => setPicture((picture) => ({ ...picture, fill })),
    reset: changed ? () => setPicture(STRAIGHT) : null,
  }, [video, turn, mirror, fill, changed])
}
