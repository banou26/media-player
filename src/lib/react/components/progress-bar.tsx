/// <reference types="@emotion/react/types/css-prop" />
import type { CSSProperties, DOMAttributes } from 'react'
import type { PlayerMedia } from '../media'

import { useEffect, useMemo, useRef, useState } from 'react'
import { css } from '@emotion/react'

import { jumpTo, usePlayer } from '../player'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import { useDragValue } from '../hooks/use-drag-value'
import { fonts } from '../../utils/fonts'
import { formatTime } from '../../utils/time'
import { segmentBounds, segmentMask } from '../../utils/chapters'
import {
  clampToWindow,
  formatLiveOffset,
  fractionAtTime,
  liveBarProgress,
  mapBufferedToWindow,
  resolveMediaSeekWindow,
  safeLiveEdge,
  seekWindowFromRanges,
  timeAtFraction,
} from '../../utils/seek-window'

const style = css`
  position: relative;
  height: calc(.4 * var(--mp-unit));

  --thumbnail-width: calc(25 * var(--mp-unit));
  --thumbnail-half: calc(12.5 * var(--mp-unit));

  transition: transform .2s ease-in-out;

  margin: 0 12px;
  @media (min-width: 768px) {
    margin: 0 16px;
  }
  @media (min-width: 2560px) {
    margin: 0 24px;
  }

  user-select: none;
  cursor: pointer;
  /* drawn over the film, whatever colours the system wants for a page */
  forced-color-adjust: none;

  :hover {
    .background-bar {
      transform: scaleY(1.5);
    }
    .loaded {
      transform: scaleY(1.5);
      top: calc(-.1 * var(--mp-unit));
    }
    .play-container {
      transform: scaleY(1.5);
    }
  }

  /*
   * One copy of the track per mask, stacked.
   *
   * The rest track paints every segment except the one under the pointer, the focus track paints only that one and
   * is the only element that grows. Both are full bar width, which is what keeps every percentage
   * and every scaleX inside them meaning exactly what it meant before chapters existed: the gaps are
   * cut by a mask, not by resizing anything.
   *
   * The mask sits HERE and never on .loaded-part or .play. Those two carry a scaleX, and a mask
   * travels with its element's transform, so a gap drawn on them would slide with the fill.
   */
  .track {
    position: absolute;
    inset: 0;
    /* never a hit target: .padding is the only one, and a second would break the drag gesture and
       fire a bubbling mouseout at every boundary crossing */
    pointer-events: none;
  }

  /*
   * The segment under the pointer, on TOP of the growth the whole bar already got.
   *
   * Measured off YouTube's live player, hovering one chapter of five: every other segment goes 4px
   * to 6px, and the one under the pointer goes to 10px. Both grow about the bar's centre line, so
   * the emphasised segment bulges above and below its neighbours rather than sitting on them. 6 x
   * 1.667 is 10, and the 1.5 the layers inside already carry gets this track from 4 to exactly that.
   */
  .track.focus {
    transform: scaleY(1.667);
  }


  .background-bar {
    position: absolute;
    inset: 0;
    background-color: hsla(0, 100%, 100%, .2);
  }

  /* outside the tracks, whose mask would cut it and whose growth would stretch it */
  .saved-moment {
    position: absolute;
    top: 50%;
    width: calc(.3 * var(--mp-unit));
    height: calc(1 * var(--mp-unit));
    transform: translate(-50%, -50%);
    border-radius: calc(.2 * var(--mp-unit));
    background-color: #fff;
    box-shadow: 0 0 calc(.3 * var(--mp-unit)) rgba(0, 0, 0, .8);
    pointer-events: none;
  }

  .cursor-time {
    display: flex;
    justify-content: center;

    /* The seekbar's other hover affordance, the thumbnail below, gets a rounded box and a drop
       shadow. A source that ships no thumbnails, which is every source whose media the player does
       not own, leaves this readout as the entire preview, so it carries the same treatment instead
       of sitting as bare text on the picture. The ink comes from the player root. */
    background-color: rgba(28, 28, 28, .95);
    border-radius: calc(.4 * var(--mp-unit));
    padding: 0 calc(.6 * var(--mp-unit));
    box-shadow: 0 0 calc(1 * var(--mp-unit)) rgba(0, 0, 0, .5);

    text-shadow: 0 0 4px rgba(0, 0, 0, 1);
    ${fonts.bMedium.bold}

    gap: calc(.6 * var(--mp-unit));

    /*
     * The chapter under the pointer, next to the time, which is where the reference puts it.
     *
     * It is the one part of this pill whose width the player does not control, so it is capped and
     * ellipsised rather than allowed to push the box outside the picture. The cap and the clamp that
     * positions the pill are set together on the element, since a centred box can only be kept
     * inside the bar if the clamp knows its half width.
     */
    .chapter-title {
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
      font-weight: normal;
    }

    position: absolute;
    /* Anchored on its bottom edge rather than its top: now that it has a background its height
       follows the font size, and a top-anchored box would grow downward into the track. */
    bottom: calc(1.2 * var(--mp-unit));
    /* Sized to its content, replacing a fixed 5 unit box that \`1:04:09\` overflows. Transparent, that
       overflow was invisible; filled, it would not be. */
    width: max-content;
    white-space: nowrap;
    transform: translateX(-50%);

    pointer-events: none;
  }

  .loaded {
    transform-origin: 0 0;
    position: absolute;
    bottom: 0;
    height: calc(.4 * var(--mp-unit));
    width: 100%;
    .loaded-part {
      transform-origin: 0 0;
      bottom: 0;
      height: calc(.4 * var(--mp-unit));
      width: 100%;
      position: absolute;
      background-color: hsla(0, 100%, 100%, .4);
    }
  }

  .play-container {
    position: absolute;
    bottom: 0;
    width: 100%;
    height: calc(.4 * var(--mp-unit));
  }

  .play {
    transform-origin: 0 0;
    background-color: #f03;
    position: absolute;
    bottom: 0;
    height: calc(.4 * var(--mp-unit));
    width: 100%;
  }

  .padding {
    position: absolute;
    bottom: -7.5px;
    height: calc(2 * var(--mp-unit));
    width: 100%;

    outline: none;
    &:focus-visible {
      outline: 2px solid #fff;
      outline-offset: -3px;
      border-radius: 4px;
    }
  }

  .thumbnail {
    display: flex;
    justify-content: center;
    align-items: flex-end;

    position: absolute;
    top: calc(calc(-3.4375 * var(--mp-unit)) - var(--thumbnail-width) * 9/16);
    height: calc(var(--thumbnail-width) * 9/16);
    width: var(--thumbnail-width);

    margin-left: calc(var(--thumbnail-half) * -1);
    pointer-events: none;

    img, canvas {
      border-radius: calc(.4 * var(--mp-unit));
      box-shadow: 0 0 calc(1 * var(--mp-unit)) rgba(0, 0, 0, .5);

      /* as large as the box allows, whatever the shape of the film */
      width: min(100%, var(--thumbnail-width) * 9/16 * var(--shape, 16/9));
      aspect-ratio: var(--shape, 16/9);
    }

    /* On its side, its width is what stands upright in the box. */
    &.quarter :is(img, canvas) {
      align-self: center;
      width: min(var(--thumbnail-width) * 9/16, var(--thumbnail-width) * var(--shape, 16/9));
    }
  }

  /* a thumb is far wider than a cursor, so the hit strip grows to 44px and the track thickens */
  @media (pointer: coarse) {
    height: calc(.6 * var(--mp-unit));

    /* press feedback, coarse only: a finger has no hover, so without this the bar gives no sign
       it is being dragged */
    &.dragging {
      .background-bar, .loaded, .play-container {
        transform: scaleY(1.5);
      }
    }

    .loaded {
      height: calc(.6 * var(--mp-unit));
      .loaded-part {
        height: calc(.6 * var(--mp-unit));
      }
    }

    .play-container {
      height: calc(.6 * var(--mp-unit));
    }

    .play {
      height: calc(.6 * var(--mp-unit));
    }

    /* grows upward into the video: centred, it would hang over the control row and win hit
       testing against taps meant for play, mute and fullscreen */
    .padding {
      height: 44px;
      bottom: 0;
    }

    /* A swipe that begins less than 30px from the side of the screen is Back on a phone, so the playhead stays out of there. */
    margin: 0 calc(30px + env(safe-area-inset-right, 0px)) 0 calc(30px + env(safe-area-inset-left, 0px));
  }

  /* the clamp only holds the preview inside the bar while the bar is the wider of the two, so
     below that the preview is narrowed instead */
  @media (max-width: 480px) {
    --thumbnail-width: calc(18 * var(--mp-unit));
    --thumbnail-half: calc(9 * var(--mp-unit));
  }
`

/** Movement from the press, in px, past which a gesture is a scrub rather than a click. */
const SCRUB_THRESHOLD_PX = 4
/** How close to its end, in seconds, a film stands still under a scrub rather than end while the bar is held. */
const SCRUB_END = 5
/** How close to a saved moment the pointer means it, in px. */
const MOMENT_REACH_PX = 8

/** The shape of a preview, for the css above. It stays until the next one is there. */
const setShape = (preview: HTMLElement, { width, height }: { width: number, height: number }) =>
  preview.style.setProperty('--shape', String(width / height))

/** Paints the image itself, because an `<img>` would need a `blob:` url a strict `img-src` refuses. */
const BlobThumbnail = ({ blob, style }: { blob: Blob, style?: CSSProperties }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let current = true
    // emptied first, so neither a decode in flight nor a failed one leaves the last preview up
    const clear = () => {
      canvas.width = 0
      canvas.height = 0
    }
    clear()
    createImageBitmap(blob)
      .then((bitmap) => {
        try {
          if (!current) return
          canvas.width = bitmap.width
          canvas.height = bitmap.height
          setShape(canvas, bitmap)
          canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
        } finally {
          bitmap.close()
        }
      })
      .catch(() => { if (current) clear() })
    return () => { current = false }
  }, [blob])
  return <canvas ref={canvasRef} style={style}/>
}

export const ProgressBar = () => {
  const player = usePlayer()
  const { format } = useLabels()
  const currentTime = usePlayer((state) => state.currentTime)
  const duration = usePlayer((state) => state.duration)
  const isLive = usePlayer((state) => state.isLive)
  const liveSeekable = usePlayer((state) => state.liveSeekable)
  const size = usePlayer((state) => state.size)
  const downloadedRanges = usePlayer((state) => state.downloadedRanges)
  const buffered = usePlayer((state) => state.buffered)
  const indexes = usePlayer((state) => state.indexes)
  const thumbnails = usePlayer((state) => state.thumbnails)
  const thumbnailAt = usePlayer((state) => state.thumbnailAt)
  const requestThumbnail = usePlayer((state) => state.requestThumbnail)
  const chapters = usePlayer((state) => state.chapters)
  const bookmarks = usePlayer((state) => state.bookmarks)
  const seekingTo = usePlayer((state) => state.seekingTo)
  const setSourceState = usePlayer((state) => state.setSourceState)
  const hideUI = usePlayer((state) => state.hideUI)
  const picture = usePlayer((state) => state.picture)

  const liveWindow = useMemo(
    () => (isLive ? seekWindowFromRanges(Number.POSITIVE_INFINITY, liveSeekable).window : null),
    [isLive, liveSeekable],
  )
  const activeWindow = useMemo(
    () => (isLive ? liveWindow : (duration > 0 ? { start: 0, end: duration } : null)),
    [isLive, liveWindow, duration],
  )

  const currentLiveWindow = () => {
    const media = player.target?.media as PlayerMedia | undefined
    if (media) {
      const resolved = resolveMediaSeekWindow(media)
      if (resolved.isLive) return resolved.window
    }
    return liveWindow
  }

  // one past the end of this file has no place on its bar
  const moments = bookmarks?.moments.filter(({ time }) => time <= duration) ?? []

  /** The time the pointer means at `fraction`: that of a saved moment close by, unless it is dragging the playhead. */
  const timeMeantAt = (fraction: number) => {
    if (!activeWindow) return undefined
    const time = timeAtFraction(activeWindow, fraction)
    if (isScrub.current) return time
    const nearest = moments.reduce((best, moment) => Math.abs(moment.time - time) < Math.abs(best - time) ? moment.time : best, Infinity)
    const { width } = progressBarRef.current!.getBoundingClientRect()
    return Math.abs(nearest - time) / duration * width <= MOMENT_REACH_PX ? nearest : time
  }

  const seekToFraction = (fraction: number, now?: boolean) => {
    if (isLive) {
      const window = currentLiveWindow()
      if (!window || window.end <= window.start) return
      const raw = timeAtFraction(window, fraction)
      const timestamp = Math.min(clampToWindow(window, raw), safeLiveEdge(window))
      jumpTo(player, timestamp, now)
      return
    }
    let timestamp = timeMeantAt(fraction)
    if (timestamp === undefined) return
    if (now && timestamp > duration - SCRUB_END) {
      if (!player.paused) {
        pausedByScrub.current = true
        player.pause()
      }
      timestamp = Math.min(timestamp, Math.max(0, duration - 0.1))
    }
    jumpTo(player, timestamp, now)
  }

  const progressBarRef = useRef<HTMLDivElement>(null)

  const [seekFraction, setSeekFraction] = useState<number | undefined>(undefined)
  const [progressBarHoverTime, setProgressBarOverTime] = useState<number | undefined>(undefined)

  /*
   * Move the preview and the generator's next pick together.
   *
   * The frame under the pointer is both the one drawn and the one worth decoding first, and every
   * place that opens or closes the preview goes through here so the two can never disagree. The
   * request is a bare assignment inside the generator, so a pointermove costs nothing extra.
   */
  const showPreviewAt = (time: number | undefined) => {
    setProgressBarOverTime(time)
    requestThumbnail(time)
  }

  // the same truthiness the readout and the thumbnail below are drawn on
  const previewing = progressBarHoverTime !== undefined
  useEffect(() => {
    if (!previewing) return
    setSourceState({ seekPreview: true })
    return () => setSourceState({ seekPreview: false })
  }, [setSourceState, previewing])

  // faded out with the chrome, the readout is off screen while it would still hold the offer back
  useEffect(() => {
    if (hideUI) showPreviewAt(undefined)
  }, [hideUI])

  // onChange reports a bare fraction, so the device that opened the gesture is recorded on press
  const dragPointerType = useRef<string | undefined>(undefined)

  /*
   * How many changes this gesture has produced, which is what tells a click from a scrub.
   *
   * `useDragValue` reports onChange on the PRESS and again on every move, so a click that drifts one
   * pixel produces two. Counting them is exact where a timer is not: the first is the press, and
   * anything after it is the pointer actually moving.
   */
  const changesThisPress = useRef(0)
  const latestFraction = useRef<number | undefined>(undefined)
  const pressFraction = useRef<number | undefined>(undefined)
  const pressedAt = useRef(0)
  /*
   * Whether this gesture has become a scrub, latched once it has.
   *
   * A pixel of drift is a click, not a drag: every real mouse produces some. Counting changes was
   * not enough, because that pixel arrives as a pointermove and so looked like scrubbing, which put
   * the playhead onto unbuffered ground before its data existed and wedged firefox exactly as
   * before. Distance from the press is the honest test, and it latches so that dragging back toward
   * the origin does not flip the gesture back into a click.
   */
  const isScrub = useRef(false)
  const pausedByScrub = useRef(false)

  const onSeekDrag = (fraction: number) => {
    changesThisPress.current += 1
    latestFraction.current = fraction
    if (pressFraction.current === undefined) {
      pressFraction.current = fraction
    } else if (!isScrub.current) {
      const width = progressBarRef.current?.getBoundingClientRect().width ?? 0
      if (Math.abs(fraction - pressFraction.current) * width > SCRUB_THRESHOLD_PX) isScrub.current = true
    }
    setSeekFraction(fraction)
    if (dragPointerType.current === 'mouse') return
    showPreviewAt(timeMeantAt(fraction))
  }

  const at = seekingTo ?? currentTime
  const { dragging, handlers } = useDragValue({
    ref: progressBarRef,
    onChange: onSeekDrag,
    slider: {
      label: format(LABELS.playbackPosition),
      min: Math.round(liveWindow?.start ?? 0),
      max: Math.round(liveWindow?.end ?? duration),
      now: Math.round(at),
      text: isLive ? formatLiveOffset(liveWindow, at, format(LABELS.live)) : formatTime(at),
    },
  })

  const onDragStart: DOMAttributes<HTMLDivElement>['onPointerDown'] = (ev) => {
    dragPointerType.current = ev.pointerType
    pressedAt.current = at
    changesThisPress.current = 0
    pressFraction.current = undefined
    isScrub.current = false
    handlers.onPointerDown(ev)
  }

  const onDragEnd: DOMAttributes<HTMLDivElement>['onPointerUp'] = (ev) => {
    handlers.onPointerUp(ev)
    /*
     * The seek that counts, and the only one allowed to move the playhead onto new ground.
     *
     * Where the gesture ENDED is the position anyone is waiting for, and it is issued through
     * `requestSeek` so the data is in place before the element demuxes there. A seek into a hole is
     * what wedges firefox's decoder, and the whole gesture exists to arrive at this one moment.
     */
    // a finger that the phone takes for a gesture of its own, like Back, has chosen no place
    const taken = ev.type === 'pointercancel'
    // a pointerup with no press behind it is not this gesture, and must not seek anywhere
    const fraction = changesThisPress.current > 0 && !taken ? latestFraction.current : undefined
    // before the seek, since playing at the very end starts the film over
    if (pausedByScrub.current) void player.play().catch(() => {})
    pausedByScrub.current = false
    if (fraction !== undefined) seekToFraction(fraction)
    else if (isScrub.current) jumpTo(player, pressedAt.current)
    changesThisPress.current = 0
    isScrub.current = false
    pressFraction.current = undefined
    // a lifted finger leaves nothing over the bar, so the preview it opened closes with it
    if (ev.pointerType === 'mouse') return
    showPreviewAt(undefined)
  }

  // offsetX is relative to whichever child is under the pointer, and a captured pointer has none
  const timeAtClientX = (clientX: number) => {
    if (!progressBarRef.current) return undefined
    const { left, right } = progressBarRef.current.getBoundingClientRect()
    const width = right - left
    if (width <= 0) return undefined
    return timeMeantAt(Math.min(Math.max((clientX - left) / width, 0), 1))
  }

  /*
   * A browser follows a tap with a mouseover and a mousemove at the tap, after the lift has closed
   * the preview, and on a phone no mouse ever moves away to close it again: the readout stays up and
   * the skip offer stays hidden behind it. Those are the only mouse events here with no pointer event
   * of type mouse before them. Mouse events stay the trigger, since a host's jsdom suite hovers with
   * them.
   */
  const lastPointerType = useRef('mouse')
  const onPointer: DOMAttributes<HTMLDivElement>['onPointerMove'] = (ev) => {
    lastPointerType.current = ev.pointerType
  }

  const onProgressBarOver: DOMAttributes<HTMLDivElement>['onMouseMove'] = (ev) => {
    if (lastPointerType.current === 'touch') return
    showPreviewAt(timeAtClientX(ev.clientX))
  }

  const hideProgressBarTime = () => {
    if (!progressBarRef.current) return
    showPreviewAt(undefined)
  }

  // duration is 0 until metadata lands, which is never a divisor
  const timePercentage = (time: number) => {
    if (isLive) return liveWindow ? fractionAtTime(liveWindow, time) * 100 : 100
    return duration ? (time / duration) * 100 : 0
  }

  const loadedPart = (key: number, start: number, end: number) => {
    const rangeDuration = Number((end - start).toFixed(4)) // to prevent cases like `0.9995140832939585`
    const left = start * 100
    return (
      <div key={key} className="loaded-part" style={{ transform: `scaleX(${rangeDuration})`, marginLeft: `${left}%` }}></div>
    )
  }

  const liveWindowStart = liveWindow?.start
  const liveWindowEnd = liveWindow?.end
  // download percentage is not time percentage: headers and fonts can run to tens of megabytes
  const loadedParts = useMemo(() => {
    if (isLive) {
      if (liveWindowStart === undefined || liveWindowEnd === undefined) return []
      return mapBufferedToWindow(buffered, { start: liveWindowStart, end: liveWindowEnd })
        .map(([start, end], i) => loadedPart(i, start, end))
    }
    // a media the player does not own brings no bytes, so the element's own buffered time is all there is
    return size === undefined
      ? (duration ? buffered.map(([start, end], i) => loadedPart(i, start / duration, end / duration)) : [])
      : downloadedRanges
        ?.map((range, i) => {
          if (!size || !duration) return null
          const matchingIndexes = indexes.filter(index => range.startByteOffset <= index.pos && index.pos <= range.endByteOffset)
          const firstIndex = matchingIndexes.at(0)
          const lastIndex = matchingIndexes.at(-1)
          if (!firstIndex || !lastIndex) return null
          return loadedPart(i, firstIndex.timestamp / duration, lastIndex.timestamp / duration)
        })
      ?? []
  }, [
    isLive, liveWindowStart, liveWindowEnd, duration, size,
    isLive || size === undefined ? buffered : undefined,
    indexes.length,
    downloadedRanges?.map(({ startByteOffset, endByteOffset }) => `${startByteOffset}/${endByteOffset}`).join(','),
  ])


  /*
   * Follow the pointer while it is actually moving, and NOT on the press itself.
   *
   * Seeking on the press is what defeated the first version of this: a click that drifts a pixel
   * looked like a drag, so the playhead jumped onto unbuffered ground before its data existed, which
   * is exactly the wedge. A scrub still follows the pointer, because a drag has never reproduced the
   * fault (its seeks land ~28ms apart, far too fast for a drain to complete) and a frozen picture
   * during a scrub would be a real regression. The settled position is handled on release.
   */
  useEffect(() => {
    if (seekFraction === undefined) return
    if (!dragging || !isScrub.current) return
    seekToFraction(seekFraction, true)
  }, [player, dragging, seekFraction, duration, isLive])

  /*
   * Where the bar is drawn, which is not always where the element is.
   *
   * Three sources, in the order they beat each other. A drag is the pointer's own position, so the
   * bar tracks the finger exactly rather than trailing the element through a seek per move. A
   * settled seek is its target, held until the element gets there. Everything else is the element.
   *
   * The point of the first two is that a seek takes a few hundred milliseconds to present a frame,
   * and a bar that waits for it looks like it ignored the click.
   */
  const scaleX = useMemo(() => {
    if (isLive) {
      return liveBarProgress(liveWindow, currentTime, {
        seekingTo,
        dragging,
        dragFraction: seekFraction,
      }).scaleX
    }
    if (!duration) return 0
    if (dragging && seekFraction !== undefined) return seekFraction
    const at = seekingTo ?? currentTime
    return typeof at === 'number' ? at / duration : 0
  }, [isLive, liveWindow, duration, currentTime, dragging, seekFraction, seekingTo])

  const chapterDuration = isLive ? 0 : duration
  const bounds = useMemo(() => segmentBounds(chapters, chapterDuration), [chapters, chapterDuration])
  const segmented = bounds.length > 0

  /*
   * Which segment the pointer is in, or -1.
   *
   * Compared against `undefined` rather than tested for truth: a hover at exactly time zero is a
   * real hover, and the falsy check used elsewhere in this file silently drops it.
   */
  const focusedSegment = useMemo(() => {
    if (!segmented || progressBarHoverTime === undefined || !duration) return -1
    const at = (progressBarHoverTime / duration) * 100
    const found = bounds.findIndex((from, i) => i < bounds.length - 1 && at >= from && at < bounds[i + 1]!)
    // past the last boundary the pointer is in the final segment, which no `at < to` test catches
    return found >= 0 ? found : bounds.length - 2
  }, [segmented, bounds, progressBarHoverTime, duration])

  const restMask = useMemo(
    () => segmented ? segmentMask(bounds, (i) => i !== focusedSegment) : undefined,
    [segmented, bounds, focusedSegment],
  )
  const focusMask = useMemo(
    () => focusedSegment >= 0 ? segmentMask(bounds, (i) => i === focusedSegment) : undefined,
    [bounds, focusedSegment],
  )

  /** The chapter the pointer is over. Absent while it is over un-named time between chapters. */
  const hoveredChapter = useMemo(() => {
    if (progressBarHoverTime === undefined) return undefined
    return chapters.find(({ start, end }) => start <= progressBarHoverTime && progressBarHoverTime < end)
  }, [chapters, progressBarHoverTime])
  const hoveredMoment = moments.find(({ time }) => time === progressBarHoverTime)
  const hoveredName = hoveredMoment ? hoveredMoment.title || format(LABELS.savedMoment) : hoveredChapter?.title

  // an empty url is a gap sentinel, so it renders nothing
  const thumbnail = useMemo(() => {
    if (progressBarHoverTime === undefined) return undefined
    if (thumbnailAt) return thumbnailAt(progressBarHoverTime)
    if (!thumbnails.length) return undefined
    return (
      thumbnails
        .find(({ startTime, endTime }) =>
          startTime <= progressBarHoverTime && progressBarHoverTime < endTime
        )
    )
  }, [thumbnails, thumbnailAt, progressBarHoverTime])
  // as the picture is shown
  const thumbnailStyle = picture && (picture.turn || picture.mirror)
    ? { transform: `rotate(${picture.turn}deg) scaleX(${picture.mirror ? -1 : 1})` }
    : undefined

  /*
   * The whole track, drawn once per mask.
   *
   * Every layer inside is full bar width whichever mask it carries, so the loaded parts' percentage
   * offsets and both scaleX transforms keep meaning what they meant before chapters existed. Only
   * what is painted differs.
   */
  const track = (variant: 'focus' | undefined, mask: string | undefined) => (
    <div
      className={variant ? `track ${variant}` : 'track'}
      style={mask ? { maskImage: mask } : undefined}
    >
      <div className="background-bar" />
      {/* bar showing the currently loaded progress */}
      <div className="loaded">
        {loadedParts}
      </div>
      {/* bar displaying the current playback progress */}
      <div className="play-container">
        <div className="play" style={{ transform: `scaleX(${scaleX})` }}></div>
      </div>
    </div>
  )

  return (
    <div
      css={style}
      ref={progressBarRef}
      className={[
        'progress-bar',
        dragging ? 'dragging' : '',
        segmented ? 'segmented' : '',
      ].filter(Boolean).join(' ')}
      onPointerDown={onPointer}
      onPointerMove={onPointer}
      onMouseMove={onProgressBarOver}
      onMouseOut={hideProgressBarTime}
    >
      {track(undefined, restMask)}
      {
        progressBarHoverTime !== undefined
          ? (
            <div
              className="cursor-time"
              /* the inset grew with the pill: content sized and centred, its half width is now the
                 padding plus the text, so the old 18px let a filled box hang past both ends. With a
                 chapter title the box is wider again and capped, so the clamp switches to half that
                 cap, which is the only width a centred box can be kept inside the bar by. */
              style={{
                left: hoveredName
                  ? `clamp(var(--thumbnail-half), ${timePercentage(progressBarHoverTime)}%, calc(100% - var(--thumbnail-half)))`
                  : `clamp(calc(3 * var(--mp-unit)), ${timePercentage(progressBarHoverTime)}%, calc(100% - calc(3 * var(--mp-unit))))`,
                maxWidth: hoveredName ? 'var(--thumbnail-width)' : undefined,
              }}
            >
              <span className="cursor-time-value">
                {isLive ? formatLiveOffset(liveWindow, progressBarHoverTime, format(LABELS.live)) : formatTime(progressBarHoverTime)}
              </span>
              {hoveredName ? <span className="chapter-title" dir="auto">{hoveredName}</span> : undefined}
            </div>
          )
          : undefined
      }
      <div className="progress"></div>
      {/* bar to show when hovering to potentially seek */}
      <div className="hover"></div>
      {/* the segment under the pointer, drawn taller. Sits after the flat track so it paints over
          it, and before .padding so it never takes the press. */}
      {focusMask ? track('focus', focusMask) : undefined}
      {moments.map(({ time }, index) => (
        <div key={index} className="saved-moment" style={{ left: `${timePercentage(time)}%` }} />
      ))}
      <div className="scrubber"></div>
      <div
        className="padding"
        {...handlers}
        onPointerDown={onDragStart}
        onPointerUp={onDragEnd}
        onPointerCancel={onDragEnd}
      ></div>
      <div
        className={picture && picture.turn % 180 ? 'thumbnail quarter' : 'thumbnail'}
        style={{ left: `clamp(var(--thumbnail-half), ${timePercentage(progressBarHoverTime ?? 1)}%, calc(100% - var(--thumbnail-half)))` }}
      >
        {
          thumbnail?.url
            ? <img
              src={thumbnail.url}
              style={thumbnailStyle}
              onLoad={({ currentTarget: image }) => setShape(image, { width: image.naturalWidth, height: image.naturalHeight })}
            />
            : thumbnail && 'blob' in thumbnail
              ? <BlobThumbnail blob={thumbnail.blob} style={thumbnailStyle}/>
              : undefined
        }
      </div>
    </div>
  )
}

export default ProgressBar
