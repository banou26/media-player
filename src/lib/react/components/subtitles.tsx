/// <reference types="@emotion/react/types/css-prop" />
import { useRef } from 'react'
import { css } from '@emotion/react'
import { Captions, CaptionsOff, Search, SlidersHorizontal, Upload } from 'lucide-react'

import { usePlayer } from '../player'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import { TooltipDisplay } from './tooltip-display'
import { pressable } from './menu'
import { TrackMenu, popoverStyle, useMenu } from './track-menu'
import { SubtitleSettingsMenu } from './subtitle-settings'
import { CueSyncMenu } from './cue-sync'

const SUBTITLE_FILE_ACCEPT = '.srt,.vtt,.ass,.ssa,.sup'

const style = css`
/* Not a containing block, for the reason given on popoverStyle: the menu anchors to the control bar,
   which is the width of the player box, so it can be clamped to it. */
position: static;

.subtitles {
  /* the icon keeps its size, the pressable box grows around it */
  @media (pointer: coarse) {
    box-sizing: border-box;
    justify-content: center;

    min-width: 44px;
    min-height: 44px;
  }
}

${popoverStyle}
`

/** Whether there is a list to open: a track to choose, or a host that finds more. */
export const useSubtitlesOffered = () => usePlayer((state) => state.subtitleTracks.length > 0 || !!state.browseSubtitles)

export type SubtitlePage = 'subtitles' | 'subtitleSettings' | 'cues'

type SubtitleMenu = Pick<ReturnType<typeof useMenu>, 'back' | 'leave' | 'pending' | 'failed' | 'runSelect'> & {
  page: string
  go: (page: SubtitlePage) => void
}

const SubtitleTracks = ({ menu, onBack, onPickFiles }: { menu: SubtitleMenu, onBack?: () => void, onPickFiles?: () => void }) => {
  const { format } = useLabels()
  const subtitleTracks = usePlayer((state) => state.subtitleTracks)
  const selectedSubtitleTrack = usePlayer((state) => state.selectedSubtitleTrack)
  const selectSubtitleTrack = usePlayer((state) => state.selectSubtitleTrack)
  const subtitleOffLabel = usePlayer((state) => state.subtitleOffLabel)
  const subtitleSettings = usePlayer((state) => state.subtitleSettings)
  const browseSubtitles = usePlayer((state) => state.browseSubtitles)
  const pickSubtitleFiles = usePlayer((state) => state.pickSubtitleFiles)
  const { go, leave, pending, failed, runSelect } = menu
  const busy = pending !== undefined

  const footer = (browseSubtitles || (pickSubtitleFiles && onPickFiles)) ? (
    <>
      {pickSubtitleFiles && onPickFiles ? (
        <div
          role='button'
          aria-disabled={busy || undefined}
          className={['track-footer-action', 'add-subtitle-file', busy ? 'unavailable' : null].filter(Boolean).join(' ')}
          {...pressable(busy ? undefined : onPickFiles)}
        >
          <Upload aria-hidden='true' />
          <span className='track-label'>{format(LABELS.addSubtitleFile)}</span>
        </div>
      ) : null}
      {browseSubtitles ? (
        <div
          role='button'
          aria-disabled={busy || undefined}
          className={['track-footer-action', 'browse-subtitles', busy ? 'unavailable' : null].filter(Boolean).join(' ')}
          {...pressable(busy ? undefined : () => {
            leave()
            browseSubtitles.request()
          })}
        >
          <Search aria-hidden='true' />
          <span className='track-label'>{browseSubtitles.title?.trim() || format(LABELS.browseSubtitles)}</span>
        </div>
      ) : null}
    </>
  ) : undefined

  return (
    <TrackMenu
      title={format(LABELS.subtitles)}
      tracks={subtitleTracks}
      selected={selectedSubtitleTrack}
      onSelect={(id) => runSelect(id ?? null, () => selectSubtitleTrack(id))}
      onBack={onBack}
      offLabel={subtitleTracks.length ? (subtitleOffLabel ?? format(LABELS.subtitlesOff)) : undefined}
      pending={pending}
      failed={failed}
      headerAction={subtitleTracks.length && subtitleSettings ? (
        <button
          type='button'
          className='track-header-action subtitle-options-btn'
          aria-label={format(LABELS.subtitleSettings)}
          onClick={() => go('subtitleSettings')}
        >
          <SlidersHorizontal />
        </button>
      ) : undefined}
      footerAction={footer}
    />
  )
}

/** The list and the pages behind it, the same for the captions button and for the settings menu's row. */
export const SubtitlePages = ({ menu, onBack, onPickFiles }: { menu: SubtitleMenu, onBack?: () => void, onPickFiles?: () => void }) => {
  const track = usePlayer((state) => state.selectedSubtitleTrack)
  const { page, go, back } = menu
  if (page === 'subtitles') return <SubtitleTracks menu={menu} onBack={onBack} onPickFiles={onPickFiles} />
  if (page === 'subtitleSettings') return <SubtitleSettingsMenu onBack={back} onCueSync={() => go('cues')} />
  return page === 'cues' ? <CueSyncMenu key={track} onBack={back} /> : null
}

/**
 * Subtitles, one click from the control bar.
 *
 * The settings menu has them too, but this is the most-reached control in the player, and behind the gear it is two
 * clicks deep. Audio stays in there: switching it is rare, and on a source that owns its own player it is slow enough to
 * be a considered act.
 */
export const SubtitlesAction = () => {
  const { format } = useLabels()
  const offered = useSubtitlesOffered()
  const pickSubtitleFiles = usePlayer((state) => state.pickSubtitleFiles)
  const subtitleFileAccept = usePlayer((state) => state.subtitleFileAccept) || SUBTITLE_FILE_ACCEPT
  const fileInputRef = useRef<HTMLInputElement>(null)
  // Read from the store, never from `pending`: mid-switch the selection has not moved, and flipping
  // the glyph early is the same lie a tick on the pending row would be.
  const on = usePlayer((state) => state.selectedSubtitleTrack !== undefined)
  const menu = useMenu<SubtitlePage>('subtitles')
  const { open, toggle, leave, containerRef } = menu

  if (!offered) return null

  return (
    <div css={style} ref={containerRef}>
      <TooltipDisplay
        id='subtitles'
        disabled={open}
        text={
          <button
            className='subtitles'
            type='button'
            onClick={toggle}
            aria-label={format(LABELS.subtitles)}
            aria-expanded={open}
            aria-pressed={on}
          >
            {on ? <Captions className='captions' /> : <CaptionsOff className='captions-off' />}
          </button>
        }
        toolTipText={<span>{format(LABELS.subtitles)}</span>}
      />
      {pickSubtitleFiles ? (
        <input
          ref={fileInputRef}
          type='file'
          className='subtitle-file-input'
          accept={subtitleFileAccept}
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? [])
            event.currentTarget.value = ''
            if (!files.length) return
            pickSubtitleFiles(files)
            leave()
          }}
        />
      ) : null}
      {open ? <SubtitlePages menu={menu} onPickFiles={pickSubtitleFiles ? () => fileInputRef.current?.click() : undefined} /> : null}
    </div>
  )
}

export default SubtitlesAction
