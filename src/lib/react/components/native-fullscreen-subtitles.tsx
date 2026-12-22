import { useEffect, useState } from 'react'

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
    const wanted = new Map(toLines(cues).map(({ start, end, text }) => {
      const cue = new VTTCue(start + offset, end + offset, text.replaceAll('&', '&amp;').replaceAll('<', '&lt;'))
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

/**
 * An iPhone puts the video element alone in full screen, where nothing drawn beside it can be seen. The lines of the
 * chosen subtitle go along in a text track, which the phone draws by itself.
 */
export const NativeFullscreenSubtitles = ({ video }: { video: HTMLVideoElement }) => {
  const { format } = useLabels()
  const [track, setTrack] = useState<TextTrack>()
  useEffect(() => {
    const hide = () => {
      const track = added.get(video)
      if (track) track.mode = 'disabled'
      setTrack(undefined)
    }
    const show = () => {
      const track = added.get(video) ?? video.addTextTrack('subtitles', format(LABELS.subtitles))
      added.set(video, track)
      track.mode = 'showing'
      setTrack(track)
    }
    video.addEventListener('webkitbeginfullscreen', show)
    video.addEventListener('webkitendfullscreen', hide)
    return () => {
      video.removeEventListener('webkitbeginfullscreen', show)
      video.removeEventListener('webkitendfullscreen', hide)
      hide()
    }
  }, [video])
  return track ? <Lines track={track} /> : null
}
