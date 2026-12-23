import { useEffect, useState } from 'react'

import { escapeCueText } from '../../engine/subtitle-cues'
import { LABELS } from '../../labels'
import { useLabels } from '../labels'
import { usePlayer } from '../player'
import { toLines, useSubtitleCues } from './cue-sync'

const Lines = ({ track }: { track: TextTrack }) => {
  const cues = useSubtitleCues()
  const offset = usePlayer((state) => state.subtitleSettings?.offset ?? 0)
  useEffect(() => {
    // off in the phone's own menu
    if (!track.cues) return
    const wanted = new Map(toLines(cues).map(({ start, end, text, markup }) => {
      const cue = new VTTCue(start + offset, end + offset, markup ?? escapeCueText(text))
      return [[cue.startTime, cue.endTime, cue.text].join(' '), cue]
    }))
    // what is on the screen stays there while the rest of the file brings more
    for (const cue of [...track.cues] as VTTCue[]) {
      if (!wanted.delete([cue.startTime, cue.endTime, cue.text].join(' '))) track.removeCue(cue)
    }
    for (const cue of wanted.values()) track.addCue(cue)
  }, [track, cues, offset])
  return null
}

// a track that was added to an element stays there
const added = new WeakMap<HTMLVideoElement, TextTrack>()

const CHANGES = ['webkitbeginfullscreen', 'webkitendfullscreen', 'webkitpresentationmodechanged']

type WebKitVideo = HTMLVideoElement & { webkitDisplayingFullscreen?: boolean, webkitPresentationMode?: string }

/**
 * An iPhone puts the video element alone in full screen, Safari in its picture in picture window, and Chrome on Android in
 * the window that it makes of a page in full screen when another app opens. Nothing drawn beside it can be seen there. The
 * lines of the chosen subtitle go along in a text track, which the browser draws by itself.
 */
export const NativeFullscreenSubtitles = ({ video, layer }: { video: WebKitVideo, layer: HTMLElement | null }) => {
  const { format } = useLabels()
  const [track, setTrack] = useState<TextTrack>()
  useEffect(() => {
    let shown: boolean | undefined
    const show = (wanted = false) => {
      // asked again when the phone is turned, and its own menu may have turned them off
      if (wanted === shown) return
      shown = wanted
      if (wanted && !added.has(video)) added.set(video, video.addTextTrack('subtitles', format(LABELS.subtitles)))
      const track = added.get(video)
      if (track) track.mode = wanted ? 'showing' : 'disabled'
      setTrack(wanted ? track : undefined)
    }
    const sync = () => show(
      video.webkitDisplayingFullscreen || video.webkitPresentationMode === 'picture-in-picture'
      // Chrome tells nothing of its window, but hides all that is beside the video (149, 2026-12-23)
      || (!!document.fullscreenElement && layer?.getClientRects().length === 0),
    )
    // the player before may have left it there
    sync()
    for (const type of CHANGES) video.addEventListener(type, sync)
    const hides = new ResizeObserver(sync)
    if (layer) hides.observe(layer)
    return () => {
      hides.disconnect()
      for (const type of CHANGES) video.removeEventListener(type, sync)
      show(false)
    }
  }, [video, layer])
  return track ? <Lines track={track} /> : null
}
