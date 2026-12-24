/// <reference types="@emotion/react/types/css-prop" />
import type { ReactNode } from 'react'
import type { Labels } from '../labels'
import type { PlayerMedia } from '../media'
import type { LabelledError } from '../../labels'

import { css, keyframes } from '@emotion/react'

import { usePlayer } from '../player'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import { latePictures } from '../../engine/video-surface'
import { fonts } from '../../utils/fonts'
import { isTimeBuffered } from '../../utils/seek-window'

/**
 * The subtitle layer.
 *
 * A container rather than the `<canvas>` this used to render. From jassub 2 the canvas belongs to
 * the renderer: the constructor transfers it to a worker, which an element accepts exactly once for
 * its whole life, and `destroy()` removes it from the document. React can own neither, and this
 * pipeline is rebuilt in place on an audio track change and on an element recovery, so the canvas is
 * created per jassub instance inside this box instead.
 *
 * The geometry is unchanged. The layer covers the picture and centres its child the way the chrome
 * root centred the canvas directly, so jassub's inline pixel size still wins over the percentages
 * and its inline `top` and `left` are still neutralised.
 */
const style = css`
  display: flex;
  justify-content: center;
  align-items: center;

  canvas {
    top: unset !important;
    left: unset !important;
    width: 100%;
    height: 100%;
    margin: auto;
    pointer-events: none;
  }
`

const titleStyle = css`
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  padding: calc(1.2 * var(--mp-unit)) calc(1.6 * var(--mp-unit));
  /* clears a notch once the player is fullscreen; resolves to zero everywhere else */
  --mp-title-inset: env(safe-area-inset-top, 0px);
  /* two buttons of Safari lie there on an iPad. It tells where they end, and still does afterwards (26.5) */
  *:fullscreen & {
    --mp-title-inset: env(fullscreen-inset-top, env(safe-area-inset-top, 0px));
  }
  padding-top: calc(calc(1.2 * var(--mp-unit)) + var(--mp-title-inset));
  ${fonts.headings.small}
  color: white;
  text-shadow: 0 0 4px rgba(0, 0, 0, 1);
  z-index: 2;
  pointer-events: none;

  /* one line with an ellipsis until there is width to wrap, since a release filename would
     otherwise run to four lines on a phone */
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;

  @media (min-width: 768px) {
    padding: calc(2.4 * var(--mp-unit));
    padding-top: calc(calc(2.4 * var(--mp-unit)) + var(--mp-title-inset));
    white-space: normal;
    overflow: visible;
  }

  background: linear-gradient(180deg, rgba(0,0,0,0.4) 0%, rgba(0,0,0,0.3) 30%, rgba(0,0,0,0.2) 60%, rgba(0,0,0,0.1) 80%, transparent 100%);
  transition: opacity 0.1s cubic-bezier(.4,0,1,1);
`

const spin = keyframes`
  to { transform: rotate(360deg); }
`

const loadingStyle = css`
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  justify-content: center;
  align-items: center;
  pointer-events: none;

  /* most waits are over before anyone minds them. A ring that shows stays, also when one wait goes over into another */
  transition: opacity 0s 0.5s;
  @starting-style {
    opacity: 0;
  }

  ::after {
    content: '';
    width: calc(4 * var(--mp-unit));
    height: calc(4 * var(--mp-unit));
    border-radius: 50%;
    border: 3px solid rgba(255, 255, 255, 0.25);
    border-top-color: #fff;
    animation: ${spin} 0.8s linear infinite;
  }
`

// a failure would otherwise be a black frame under a spinner that never resolves
const errorStyle = css`
  position: absolute;
  inset: auto 0 20%;
  z-index: 3;
  padding: 0 calc(2 * var(--mp-unit));
  text-align: center;
  color: #fff;
  ${fonts.bLarge.regular}
  text-shadow: 0 0 4px rgba(0, 0, 0, 1);
  pointer-events: none;
`

const KNOWN: ReadonlySet<string> = new Set(Object.values(LABELS))

const isLabelled = (error: unknown): error is LabelledError =>
  error instanceof Error && KNOWN.has((error as Partial<LabelledError>).label ?? '')

// a failure the engine labelled says what is wrong, the text of any other one is for the list of errors
const errorMessage = (error: unknown, { format }: Labels) =>
  isLabelled(error)
    ? (format as (label: string, values?: LabelledError['values']) => string)(error.label, error.values)
    : format(LABELS.failed)

export const Overlay = ({ onSubtitleRef, subtitleOverlay }: {
  onSubtitleRef: (element: HTMLDivElement | null) => void
  subtitleOverlay?: ReactNode
}) => {
  const labels = useLabels()
  const title = usePlayer((state) => state.title)
  const hideUI = usePlayer((state) => state.hideUI)
  const playbackError = usePlayer((state) => state.playbackError)
  const player = usePlayer()
  /**
   * What the picture waits for: something that takes a while, as a film that is being opened or a jump to a place that is
   * not loaded, or something that may be over at once.
   */
  const wait = usePlayer(({ size, ready, details, seekingTo }) => {
    // asked itself, since the store hears late that a film has started, and in Safari never what a film has loaded
    const media = player.target?.media as PlayerMedia | undefined
    if (!media) return
    const { paused, readyState, duration, seeking, currentTime, buffered } = media
    const target = seekingTo ?? (seeking && !size ? currentTime : undefined)
    const unloaded = target !== undefined && !!buffered?.length && !isTimeBuffered(buffered, target)
    // Safari does not say that it has nothing for the place it jumps to
    const stands = !paused && (readyState < HTMLMediaElement.HAVE_FUTURE_DATA || unloaded || !!latePictures.get(media)?.())
    const opening = !!size && !ready
    if (!opening && seekingTo === undefined && !stands) return
    // a film that is opened again, as for another audio track, has its details already
    return unloaded || (size ? opening && !details : !duration) ? 'long' : 'short'
  })

  return (
    <>
      {title
        ? (
          <div
            className="title"
            dir="auto"
            css={titleStyle}
            style={{ ...hideUI ? { opacity: '0', pointerEvents: 'none' } : {} }}
          >
            {title}
          </div>
        )
        : undefined}
      {wait && !playbackError
        ? <div css={loadingStyle} style={wait === 'long' ? { transition: 'none' } : undefined} />
        : undefined}
      {playbackError
        ? <div css={errorStyle} role="alert" dir="auto">{errorMessage(playbackError, labels)}</div>
        : undefined}
      <div className="subtitles" ref={onSubtitleRef} css={style}>{subtitleOverlay}</div>
    </>
  )
}

export default Overlay
