/// <reference types="@emotion/react/types/css-prop" />
import type { ReactNode, Ref } from 'react'
import type { AmbientFillMode } from '../../engine/ambient'
import type { ViewportBox } from '../source-feature'
import type { EpisodeNavigation, HostFullscreen, SourceSwitch } from '../video-player'

import { Children, Fragment, isValidElement, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { css } from '@emotion/react'
import { FastForward } from 'lucide-react'

import { leaveVideo, takeVideo } from '../../engine/autoplay'
import { jumpTo, usePlayer, togglePlayerPlayback } from '../player'
import { usePlayerWindow } from '../player-window'
import { useWheel } from '../hooks/use-wheel'
import { stepVolume } from '../shortcuts'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import { isChromiumEngine } from '../../utils/chromium'
import { isSubtitleFile } from '../../utils/external-subtitles'
import { clampSeekStep, clampToWindow, DEFAULT_SEEK_STEP, resolveMediaSeekWindow, staysAtStart } from '../../utils/seek-window'
import type { PlayerMedia } from '../media'
import { Overlay } from './overlay'
import { AmbientBars } from './ambient-glow'
import ControlBar from './control-bar'
import BurnInHint from './burn-in-hint'
import { StatsOverlay } from './stats-overlay'
import { HostKeepsFullscreen, TooltipLayerContext } from './tooltip-display'
import SkipChapter from './skip-chapter'

const AUTO_HIDE_DELAY = 3_000
const HOLD_DELAY_MS = 350
const HOLD_MOVE_PX = 12
const HOLD_RATE = 2
const DOUBLE_TAP_MS = 300
const SEEK_BURST_MS = 600
const SEEK_FEEDBACK_MS = 650

/**
 * One overlay item's own layer: the whole player box, and nothing else in it.
 *
 * The box is what makes an item positionable at all. Dropped straight into the chrome an item is
 * absolutely positioned with no inset, which resolves to its static position, and the chrome centres
 * its children, so a download readout came out painted across the middle of the picture. With this
 * the app writes ordinary CSS against the picture: `top: 0; right: 0` is the top right corner of the
 * video and of nothing else.
 *
 * One layer per item rather than one for all of them, so an item's own CSS can never move a sibling.
 */
const overlayItemStyle = css`
  position: absolute;
  inset: 0;
  z-index: 2;
  /* Never eats a click: click-to-pause still reaches the video underneath, and an item that needs a
     pointer (a tooltip anchor, a button) sets \`pointer-events: auto\` on itself. */
  pointer-events: none;
  /* visibility, not only opacity: an item that took pointer events back would otherwise stay
     hoverable while faded out, popping a tooltip over nothing. It cascades where pointer-events does
     not, and transitioning it holds the item on screen for the length of the fade. */
  transition: opacity 0.1s cubic-bezier(.4,0,1,1), visibility 0.1s;

  .hide > & {
    opacity: 0;
    /* hiding a control takes the keyboard's focus from it */
    &:not(:has(:focus-visible)) { visibility: hidden; }
  }
`

/** The layer minus the control's box, both measured against the viewport. */
const holeAt = (hole: ViewportBox, layer: DOMRect) => {
  const left = hole.left - layer.left
  const top = hole.top - layer.top
  return `path(evenodd, 'M0 0H${layer.width}V${layer.height}H0Z M${left} ${top}H${left + hole.width}V${top + hole.height}H${left}Z')`
}

const style = css`
  position: relative;
  isolation: isolate;
  background-color: black;
  display: flex;
  justify-content: center;
  align-items: center;
  height: 100%;
  width: 100%;
  /* focusable with shortcuts='player', and the first key after a click on the picture would otherwise
     ring the whole player as :focus-visible */
  outline: none;

  &[data-minimal-ui='true'] {
    .title,
    .control-bar .previous,
    .control-bar .next,
    .control-bar .episodes,
    .control-bar .source-switch,
    .control-bar .actions .remote-playback,
    .control-bar .picture-in-picture,
    .control-bar .errors {
      display: none;
    }
  }

  & > div:not(:last-of-type) {
    position: absolute;
    z-index: 2;
  }

  /* The subtitle layer sits UNDER the title and the spinner, where the canvas itself used to sit.
     As a plain child div it is matched by the rule above and raised to the overlay items' level,
     which paints subtitles over the title's gradient, over the spinner and over the error text.
     Naming the type as well is what takes it back: :not() carries the specificity of its argument,
     so the rule above is (0,2,1) and a bare .subtitles at (0,2,0) loses to it whatever the source
     order, while div.subtitles ties at (0,2,1) and second place in the same block then wins.
     subtitle-layering.browser.test.tsx measures the computed value rather than trusting this. */
  & > div.subtitles {
    inset: 0;
    z-index: 1;
    pointer-events: none;
  }

  /* Over everything, the control bar included, while a click on the picture in picture control is let
     through, with a hole at the control. Inside the hole every pointer event goes to the host's
     document and this one hears nothing, so the pointer arriving on this layer is the only sign here
     that it left the control. Named with its type for the specificity reason just above. */
  & > div.pass-through {
    inset: 0;
    z-index: 5;
  }

  & > div.tooltips {
    inset: 0;
    z-index: 4;
    pointer-events: none;
  }

  & > canvas,
  & > div.subtitles canvas {
    height: 100%;
    width: 100%;
    pointer-events: none;
    position: absolute;
    z-index: 1;
  }

  .video, video {
    height: 100%;
    width: 100%;
    background-color: black;
    object-fit: contain;
  }

  & > .video {
    position: relative;
  }

  /* The video and the canvases that take its place, one by one: turned as a whole, .video would turn the host's
     children too and trap them in a stacking context. */
  video[data-picture], video[data-picture] ~ :is(canvas[data-software-video], canvas[data-video-layer]) {
    transform: var(--mp-picture);
  }

  &[data-ambient-seamless='true'],
  &[data-ambient-seamless='true'] > .video,
  &[data-ambient-seamless='true'] > .video video,
  & > .video:has(> [data-ambient-bars][data-active='true']),
  & > .video:has(> [data-ambient-bars][data-active='true']) video {
    background-color: transparent;
  }

  /* In Chromium windowed mode, force subtitles and local video into regular compositor
     blending to avoid DirectComposition/MPO blackouts under JASSUB (ThaUnknown/jassub#70). */
  &[data-chromium] > div.subtitles {
    filter: opacity(0.999);
  }

  /* Target the <video> element rather than .video so caller children (e.g. inline modals at z-index 3)
     are not trapped inside a lower stacking context below .control-bar and overlays. */
  &[data-chromium]:not([data-fullscreen]) > .video[data-local] > video {
    filter: opacity(0.999);
  }

  /* Safari's window has the lines in it. The page would show them twice more: here, and small over Safari's own note, in
     the box from which the window's are painted, wherever it is. Without opacity the window has none (iPadOS 26.5). */
  &:not([data-chromium]):has(video:picture-in-picture) > div.subtitles {
    visibility: hidden;
  }
  &:not([data-chromium]) video:picture-in-picture::-webkit-media-text-track-container {
    margin-top: -200vh;
  }

  &.hide {
    cursor: none;
  }

  & > .video {
    touch-action: manipulation;
  }

  .gesture-pill,
  .gesture-seek {
    position: absolute;
    z-index: 3;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border-radius: 999px;
    background: rgba(28, 28, 28, 0.88);
    border: 1px solid rgba(255, 255, 255, 0.18);
    color: #fff;
    font-size: 13px;
    font-weight: 600;
    line-height: 1.2;
    pointer-events: none;
    user-select: none;
  }

  .gesture-pill {
    top: 16px;
    left: 50%;
    transform: translateX(-50%);

    svg {
      width: 14px;
      height: 14px;
    }
  }

  .gesture-seek {
    top: 50%;
    transform: translateY(-50%);

    &.left { left: 14%; }
    &.right { right: 14%; }
  }

  .subtitle-drop-hint {
    position: absolute;
    inset: 0;
    z-index: 4;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
    background: rgba(0, 0, 0, 0.45);

    > span {
      padding: 8px 14px;
      border-radius: 8px;
      background: rgba(28, 28, 28, 0.92);
      border: 1px solid rgba(255, 255, 255, 0.35);
      color: #fff;
      font-size: 13px;
      font-weight: 500;
    }
  }
`

/**
 * The overlay's top-level items, one entry per layer to draw.
 *
 * `Children.toArray` alone is not enough. It flattens an ARRAY and keys what it returns, but a
 * fragment stays one child, and `<>{a}{b}</>` is the shorthand an app reaches for before it reaches
 * for an array. Left unflattened both items land in one layer, where the first item's CSS decides
 * where the second one goes, which is exactly what having a layer each is for.
 *
 * Keys are built from the path rather than taken from each level, because `Children.toArray` numbers
 * from zero inside every call it makes: two fragments each holding one unkeyed item both hand back
 * `.0`, and React would treat the second layer as the first one re-rendered.
 */
const overlayItems = (node: ReactNode, prefix = ''): { key: string, item: ReactNode }[] =>
  Children.toArray(node).flatMap((child, index) => {
    const key = `${prefix}${isValidElement(child) && child.key != null ? child.key : index}`
    return isValidElement(child) && child.type === Fragment
      ? overlayItems((child.props as { children?: ReactNode }).children, `${key}/`)
      : [{ key, item: child }]
  })

/**
 * The player's own video, put in its place by hand: the one that a tap has allowed to play goes on from player to player.
 * The player before lets go of it in the commit that makes the next, and Safari 26.5 keeps an element playing, and in
 * Apple's full screen player, that is back in the page within the same task. 0.2 s later it has ended both.
 */
const OwnVideo = ({ onVideoRef }: { onVideoRef: (element: HTMLVideoElement | null) => void }) => {
  const place = useRef<HTMLElement>(null)
  const own = useRef<HTMLVideoElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  useLayoutEffect(() => {
    // it is still there where React had only hidden the player, whose film plays on
    if (video.current?.previousSibling !== place.current) {
      video.current = takeVideo(place.current!, () => own.current ??= Object.assign(document.createElement('video'), { playsInline: true }))
    }
    onVideoRef(video.current)
  }, [onVideoRef])
  // not in the effect above, which ends for a player that is only hidden too
  useEffect(() => {
    const { current } = place
    const { parentNode } = current!
    return () => {
      onVideoRef(null)
      leaveVideo(current!, parentNode)
    }
  }, [])
  // where React would have it, for what it puts before and after
  return <i hidden ref={place} />
}

export type ChromeProps = {
  ref?: Ref<HTMLDivElement> | ((element: HTMLDivElement | null) => void)
  /** Absent means render no video element: the media belongs to someone else and arrives as children. */
  onVideoRef?: (element: HTMLVideoElement | null) => void
  onSubtitleRef: (element: HTMLDivElement | null) => void
  /** Lightweight cue overlay rendered inside the subtitle layer (e.g. external tracks on remote players). */
  subtitleOverlay?: ReactNode
  /** The app's own content, over the video and outside the click-to-pause region, unlike `children`. */
  overlay?: ReactNode
  /** False draws no control bar at all, leaving the picture, the title and the overlay. */
  controls?: boolean
  shortcuts?: 'window' | 'player'
  /** Fullscreen kept by the host: a press calls its `request` instead of fullscreening the player. */
  fullscreen?: HostFullscreen
  /** False leaves the last ending out of the skip offer. */
  endingOffered: boolean
  episodeNavigation?: EpisodeNavigation
  sourceSwitch?: SourceSwitch
  /** Invoked when supported subtitle files (`.srt`, `.vtt`, `.ass`, `.ssa`) are dropped onto the player. */
  onSubtitleFileDrop?: (files: File[]) => void
  /** Inner matte-bar ambient lighting configuration when `ambientMode` is enabled. */
  ambientBars?: {
    enabled: boolean
    video: HTMLVideoElement | null
    fillMode: AmbientFillMode
    fullPage: boolean
    hasFrame: boolean
    reducedMotion: boolean
  }
  /** When true, full-page ambient lighting paints through a transparent player surface. */
  ambientSeamless?: boolean
  /** Enables scroll-wheel volume and Shift+scroll seek over the video area. Defaults to true. */
  wheelControls?: boolean
  /** Name of the currently active video enhancement layer, shown in Stats for Nerds. */
  activeLayer?: string
  children?: ReactNode
}

export const Chrome = ({ ref, onVideoRef, onSubtitleRef, subtitleOverlay, overlay, controls, shortcuts, fullscreen, endingOffered, episodeNavigation, sourceSwitch, onSubtitleFileDrop, ambientBars, ambientSeamless, wheelControls = true, activeLayer, children }: ChromeProps) => {
  const player = usePlayer()
  const { format, number } = useLabels()
  const hideUI = usePlayer((state) => state.hideUI)
  const minimalUi = usePlayer((state) => state.minimalUi?.enabled)
  const statusToast = usePlayer((state) => state.statusToast)
  const setHideUI = usePlayer((state) => state.setHideUI)
  const hasMedia = usePlayer((state) => state.hasMedia)
  const ownFullscreen = usePlayer((state) => state.fullscreen)
  const passThrough = usePlayer((state) => state.passThroughPictureInPicture)
  const inWindow = usePlayer((state) => state.inPictureInPictureWindow)
  const view = usePlayerWindow()
  const activeFullscreen = fullscreen ? fullscreen.active : ownFullscreen
  const chromium = isChromiumEngine()
  const autoHide = useRef<ReturnType<typeof setTimeout>>(undefined)
  // a tap and a click mean different things, so the last pointer kind is remembered
  const lastPointerType = useRef<string>('mouse')
  // where the mouse last was, which is where it still is when nothing has moved
  const pointer = useRef({ x: -1, y: -1 })
  // a mouse button held down with the mouse still is a drag on the seekbar or the volume, not yet over
  const pressed = useRef(false)
  // whether a key put the focus where it is, and not a press
  const keyed = useRef(false)
  const root = useRef<HTMLDivElement | null>(null)
  const [tooltipLayer, setTooltipLayer] = useState<HTMLDivElement | null>(null)
  const dragDepth = useRef(0)
  const [draggingSubtitle, setDraggingSubtitle] = useState(false)
  const subtitleDropRef = useRef(onSubtitleFileDrop)
  subtitleDropRef.current = onSubtitleFileDrop
  const hasMediaRef = useRef(hasMedia)
  hasMediaRef.current = hasMedia

  useEffect(() => {
    const element = root.current
    if (!element) return
    const onDragEnter = (event: DragEvent) => {
      if (!hasMediaRef.current || !subtitleDropRef.current) return
      if (!event.dataTransfer?.types?.includes('Files')) return
      dragDepth.current++
      setDraggingSubtitle(true)
    }
    const onDragOver = (event: DragEvent) => {
      if (!hasMediaRef.current || !subtitleDropRef.current) return
      if (!event.dataTransfer?.types?.includes('Files')) return
      event.preventDefault()
    }
    const onDragLeave = (event: DragEvent) => {
      if (!hasMediaRef.current || !subtitleDropRef.current) return
      if (!event.dataTransfer?.types?.includes('Files')) return
      if (--dragDepth.current <= 0) {
        dragDepth.current = 0
        setDraggingSubtitle(false)
      }
    }
    const onDrop = (event: DragEvent) => {
      dragDepth.current = 0
      setDraggingSubtitle(false)
      if (!hasMediaRef.current || !subtitleDropRef.current) return
      const files = Array.from(event.dataTransfer?.files ?? []).filter(isSubtitleFile)
      if (!files.length) return
      // Stop native propagation at the player element so host document/container drop handlers do not fire.
      event.preventDefault()
      event.stopPropagation()
      subtitleDropRef.current(files)
    }
    const endDrag = () => { dragDepth.current = 0; setDraggingSubtitle(false) }
    element.addEventListener('dragenter', onDragEnter)
    element.addEventListener('dragover', onDragOver)
    element.addEventListener('dragleave', onDragLeave)
    element.addEventListener('drop', onDrop)
    view.addEventListener('dragend', endDrag)
    return () => {
      element.removeEventListener('dragenter', onDragEnter)
      element.removeEventListener('dragover', onDragOver)
      element.removeEventListener('dragleave', onDragLeave)
      element.removeEventListener('drop', onDrop)
      view.removeEventListener('dragend', endDrag)
    }
  }, [view])

  useEffect(() => () => clearTimeout(autoHide.current), [])

  // The player's height, which the menus are capped by (popoverStyle). The player's window's own observer: one of the
  // page's runs with the page's rendering, which stops while the page is hidden behind a picture in picture window.
  useEffect(() => {
    const element = root.current
    if (!element) return
    if (element.clientHeight > 0) element.style.setProperty('--mp-height', `${element.clientHeight}px`)
    const observer = new view.ResizeObserver(([entry]) => element.style.setProperty('--mp-height', `${entry!.contentRect.height}px`))
    observer.observe(element)
    return () => observer.disconnect()
  }, [view])

  /*
   * With nothing loaded the chrome never hides, and anything already hidden comes back.
   *
   * Hiding is only ever reversed by a pointer move over the player, which is a fair bet while a video
   * is playing and a bad one when the box is empty: three seconds after mount the controls, the title
   * and the cursor all go, leaving a black rectangle that gives the viewer no reason to think there is
   * a player there to wave at. The effect covers the media going AWAY, which the guard below cannot:
   * its timer may already be in flight, holding a `hasMedia` that was true when it was scheduled.
   */
  useEffect(() => {
    if (hasMedia) return
    clearTimeout(autoHide.current)
    setHideUI(false)
  }, [hasMedia, setHideUI])

  /** The single door to hiding, so no path can bypass the empty-player case. */
  const hide = () => {
    if (!hasMedia) return
    const menu = root.current?.querySelector('.popover')
    // in use by a finger, or by the keyboard wherever the mouse is meanwhile
    if (menu && (lastPointerType.current !== 'mouse' || (keyed.current && menu.matches(':focus-within')))) {
      autoHide.current = setTimeout(hide, AUTO_HIDE_DELAY)
      return
    }
    setHideUI(true)
  }

  // The caller's ref still gets the element: video.js attaches the fullscreen container through it,
  // and this needs the same node to hit test against.
  const setRoot = (element: HTMLDivElement | null) => {
    root.current = element
    if (typeof ref === 'function') ref(element)
    else if (ref) (ref as { current: HTMLDivElement | null }).current = element
  }

  /**
   * Is the mouse sitting on something it could press right now?
   *
   * The hide is a timeout on the last MOVEMENT, so a pointer parked on a control still runs it out
   * and the control disappears from under the cursor. Everything then falls through to the video:
   * `elementFromPoint` at the button's own centre returns the `video`, so a click pauses playback
   * and a right click offers the browser's video menu rather than the control's. That is how a link
   * drawn in an overlay stops behaving like a link, which is what this exists to stop.
   *
   * Only what actually takes pointer events can be hit: the chrome's own layers opt out, and an
   * overlay item opts out until an app opts a child back in. The picture and the control bar are
   * excluded here because resting on them is exactly when hiding is right, unless a button is held
   * on the bar or one of its menus is open, which are still in use.
   *
   * A finger has no resting position, and `elementFromPoint` on the last tap would keep the controls up
   * forever after one press, so it counts only while it is down, as on the seek bar in a drag.
   *
   * Armed, the pointer is on the picture in picture control by definition, and `elementFromPoint`
   * answers with whatever the host put under it, since that is what takes the pointer meanwhile.
   */
  const pointerRestsOnAControl = () => {
    if (player.passThroughPictureInPicture?.armed) return true
    if (lastPointerType.current !== 'mouse') return pressed.current
    const { x, y } = pointer.current
    if (!root.current || x < 0) return false
    const hit = root.current.ownerDocument.elementFromPoint(x, y)
    if (!hit || !root.current.contains(hit) || hit.closest('.video')) return false
    if (hit.closest('.subtitle-cues')) return pressed.current
    if (hit.closest('.control-bar')) return pressed.current || !!root.current.querySelector('.control-bar [aria-expanded="true"]')
    return true
  }

  const hideUnlessTheMouseIsOnAControl = () => {
    if (pointerRestsOnAControl()) {
      autoHide.current = setTimeout(hideUnlessTheMouseIsOnAControl, AUTO_HIDE_DELAY)
      return
    }
    hide()
  }

  const hideLater = () => {
    clearTimeout(autoHide.current)
    autoHide.current = setTimeout(hideUnlessTheMouseIsOnAControl, AUTO_HIDE_DELAY)
  }
  const reveal = () => {
    setHideUI(false)
    hideLater()
  }

  // A film that starts by itself, or by a key, may never see the mouse move. Safari starts one that has to wait for a tap
  // as well, and stops it once it knows that it has sound.
  const watching = usePlayer((state) => state.hasMedia && !state.paused)
  useEffect(() => {
    if (!watching) return
    hideLater()
    const timer = autoHide.current
    return () => clearTimeout(timer)
  }, [watching])

  // Hides after the delay whether or not playback is running. A finger produces no move, so this is
  // the mouse path only and touch reveals on tap instead.
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    lastPointerType.current = event.pointerType
    if (event.pointerType !== 'mouse') return
    pointer.current = { x: event.clientX, y: event.clientY }
    // let go outside the player
    if (!event.buttons) pressed.current = false
    reveal()
  }

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    lastPointerType.current = event.pointerType
    pressed.current = true
    if (!(event.target as Element).closest('.video')) pausedBeforeClick.current = undefined
  }

  // a key opens a menu, or reaches a control, while they are hidden too
  const onFocus = ({ target, currentTarget }: React.FocusEvent<HTMLDivElement>) => {
    keyed.current = !pressed.current
    if (keyed.current ? target !== currentTarget && !target.closest('.video') : target.closest('.popover')) reveal()
  }

  const onPointerUp = ({ pointerType, target }: React.PointerEvent<HTMLDivElement>) => {
    pressed.current = false
    // only now is a finger done with a control, and the next one may be pressed as well
    if (pointerType !== 'mouse' && !(target as Element).closest('.video, .subtitle-cues')) reveal()
  }

  // undefined once a press is elsewhere, since the second half of a double click on a menu can land on the picture
  const pausedBeforeClick = useRef<boolean | undefined>(true)
  const holdTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const holdState = useRef<{
    pointerId: number
    startX: number
    startY: number
    active: boolean
    savedRate?: number
    media?: PlayerMedia
    abort?: AbortController
  } | null>(null)
  const suppressClick = useRef(false)
  const suppressTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [holdSpeedActive, setHoldSpeedActive] = useState(false)
  const lastTap = useRef<{ time: number, zone: 'left' | 'center' | 'right', hideBefore: boolean, seeking: boolean } | null>(null)
  const seekFeedbackTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [seekFeedback, setSeekFeedback] = useState<{ side: 'left' | 'right', delta: number } | null>(null)

  const clearHold = useCallback(() => {
    clearTimeout(holdTimer.current)
    holdTimer.current = undefined
    const state = holdState.current
    holdState.current = null
    state?.abort?.abort()
    if (state?.active) {
      if (state.savedRate !== undefined && player.target?.media === state.media) {
        player.setPlaybackRate(state.savedRate)
      }
      setHoldSpeedActive(false)
      suppressClick.current = true
      clearTimeout(suppressTimer.current)
      suppressTimer.current = setTimeout(() => { suppressClick.current = false }, 400)
      pausedBeforeClick.current = undefined
    }
  }, [player])

  useEffect(() => {
    const onBlur = () => clearHold()
    view.addEventListener('blur', onBlur)
    return () => {
      view.removeEventListener('blur', onBlur)
      clearHold()
      clearTimeout(suppressTimer.current)
      clearTimeout(seekFeedbackTimer.current)
    }
  }, [view, clearHold])

  const onVideoPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if ((event.target as Element).closest('.subtitle-cues, button, a, input, select, textarea')) return
    // A second finger cancels any pending hold-to-2x rather than speeding up during a pinch.
    if (holdState.current) {
      clearHold()
      return
    }
    if (player.paused || player.ended) return
    const abort = new AbortController()
    const state = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      savedRate: undefined as number | undefined,
      media: player.target?.media as PlayerMedia | undefined,
      abort,
    }
    holdState.current = state
    const onWindowMove = (moveEvent: PointerEvent) => {
      if (holdState.current !== state || state.pointerId !== moveEvent.pointerId || state.active) return
      if (Math.hypot(moveEvent.clientX - state.startX, moveEvent.clientY - state.startY) > HOLD_MOVE_PX) {
        clearHold()
      }
    }
    const onWindowEnd = (endEvent: PointerEvent) => {
      if (holdState.current !== state || state.pointerId !== endEvent.pointerId) return
      clearHold()
    }
    view.addEventListener('pointermove', onWindowMove, { signal: abort.signal })
    view.addEventListener('pointerup', onWindowEnd, { signal: abort.signal })
    view.addEventListener('pointercancel', onWindowEnd, { signal: abort.signal })
    clearTimeout(holdTimer.current)
    holdTimer.current = setTimeout(() => {
      holdTimer.current = undefined
      if (holdState.current !== state || player.paused || player.ended || player.target?.media !== state.media) {
        if (holdState.current === state) clearHold()
        return
      }
      const rate = player.playbackRate
      if (rate >= HOLD_RATE) return
      state.savedRate = rate
      state.active = true
      player.setPlaybackRate(HOLD_RATE)
      setHoldSpeedActive(true)
    }, HOLD_DELAY_MS)
  }

  const onVideoPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = holdState.current
    if (!state || state.pointerId !== event.pointerId || state.active) return
    if (Math.hypot(event.clientX - state.startX, event.clientY - state.startY) > HOLD_MOVE_PX) {
      clearHold()
    }
  }

  const onVideoPointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = holdState.current
    if (!state || state.pointerId !== event.pointerId) return
    clearHold()
  }

  const onVideoContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    if (holdState.current || suppressClick.current) event.preventDefault()
  }

  const restoreHideUI = (value: boolean) => {
    if (value) {
      clearTimeout(autoHide.current)
      hide()
    } else {
      reveal()
    }
  }

  const showSeekFeedback = (side: 'left' | 'right', delta: number) => {
    setSeekFeedback((prev) => ({ side, delta: prev?.side === side ? prev.delta + delta : delta }))
    clearTimeout(seekFeedbackTimer.current)
    seekFeedbackTimer.current = setTimeout(() => setSeekFeedback(null), SEEK_FEEDBACK_MS)
  }

  // play/pause with a mouse, show or hide the controls with a finger, which has no other way back
  const onVideoClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClick.current) {
      suppressClick.current = false
      clearTimeout(suppressTimer.current)
      return
    }
    if (lastPointerType.current === 'mouse') {
      if (event.detail > 1) return
      pausedBeforeClick.current = player.paused
      togglePlayerPlayback(player)
      return
    }
    const hideBefore = hideUI
    if (hideUI) reveal()
    else {
      clearTimeout(autoHide.current)
      hide()
    }

    const rect = event.currentTarget.getBoundingClientRect()
    const relX = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5
    const zone: 'left' | 'center' | 'right' = relX < 0.35 ? 'left' : relX > 0.65 ? 'right' : 'center'
    const now = performance.now()
    const prev = lastTap.current
    if (zone !== 'center' && prev?.zone === zone && now - prev.time <= (prev.seeking ? SEEK_BURST_MS : DOUBLE_TAP_MS)) {
      restoreHideUI(prev.hideBefore)
      const media = player.target?.media as PlayerMedia | undefined
      const seekWindow = media?.readyState ? resolveMediaSeekWindow(media).window : null
      if (seekWindow && !staysAtStart(media?.seekable)) {
        const step = clampSeekStep(player.state.seekStep ?? DEFAULT_SEEK_STEP)
        const delta = zone === 'right' ? step : -step
        const from = player.state.seekingTo ?? media!.currentTime
        jumpTo(player, clampToWindow(seekWindow, from + delta))
        showSeekFeedback(zone, delta)
      }
      lastTap.current = { time: now, zone, hideBefore: prev.hideBefore, seeking: true }
      return
    }
    if (zone === 'center' && prev?.zone === 'center' && !prev.seeking && now - prev.time <= DOUBLE_TAP_MS) {
      restoreHideUI(prev.hideBefore)
      lastTap.current = null
      if (inWindow) return
      if (fullscreen) fullscreen.request()
      else void player.toggleFullscreen().catch(() => {})
      return
    }
    lastTap.current = { time: now, zone, hideBefore, seeking: false }
  }

  // a line of the subtitles keeps its presses to itself, for the drag that moves it
  const onClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    if (lastPointerType.current !== 'mouse' && (event.target as Element).closest('.subtitle-cues')) onVideoClick(event)
  }

  // The first click toggled playback, so it is put back rather than toggled again: a remote media
  // reports its pause late, and a second toggle would read it as still playing and pause it twice.
  const onVideoDoubleClick = () => {
    if (lastPointerType.current !== 'mouse' || pausedBeforeClick.current === undefined) return
    if (pausedBeforeClick.current) player.pause()
    else void player.play().catch(() => {})
    if (inWindow) return
    if (fullscreen) fullscreen.request()
    else void player.toggleFullscreen().catch(() => {})
  }

  // relatedTarget alone is not enough: the browser fires mouseout with a null one while the pointer
  // still sits over the video, so a null is confirmed against the pointer's own coordinates.
  const onMouseOut: React.DOMAttributes<HTMLDivElement>['onMouseOut'] = (ev) => {
    const related = ev.relatedTarget as Node | null
    if (related && ev.currentTarget.contains(related)) return
    const { left, right, top, bottom } = ev.currentTarget.getBoundingClientRect()
    const inside = ev.clientX >= left && ev.clientX < right && ev.clientY >= top && ev.clientY < bottom
    if (inside) return
    clearTimeout(autoHide.current)
    hide()
  }

  const videoWheel = useWheel(
    (direction, event) => {
      if (event.shiftKey) {
        const media = player.target?.media as PlayerMedia | undefined
        const seekWindow = media?.readyState ? resolveMediaSeekWindow(media).window : null
        if (!seekWindow || staysAtStart(media?.seekable)) return
        const step = clampSeekStep(player.state.seekStep ?? DEFAULT_SEEK_STEP)
        const delta = direction > 0 ? step : -step
        const from = player.state.seekingTo ?? media!.currentTime
        jumpTo(player, clampToWindow(seekWindow, from + delta))
        showSeekFeedback(delta > 0 ? 'right' : 'left', delta)
        return
      }
      if (player.volumeAvailability === 'available') stepVolume(player, direction)
    },
    (event) => {
      if (!wheelControls || !hasMedia) return false
      if (event.shiftKey) {
        const media = player.target?.media as PlayerMedia | undefined
        const seekWindow = media?.readyState ? resolveMediaSeekWindow(media).window : null
        return !!seekWindow && !staysAtStart(media?.seekable)
      }
      return player.volumeAvailability === 'available'
    },
  )

  return (
    <div
      css={style}
      ref={setRoot}
      onPointerMove={onPointerMove}
      onPointerDownCapture={onPointerDown}
      onPointerUpCapture={onPointerUp}
      onPointerCancelCapture={onPointerUp}
      onClickCapture={onClickCapture}
      onFocus={onFocus}
      onMouseOut={onMouseOut}
      className={hideUI ? 'hide' : ''}
      data-chromium={chromium ? '' : undefined}
      data-fullscreen={activeFullscreen ? '' : undefined}
      data-minimal-ui={minimalUi ? 'true' : undefined}
      data-ambient-seamless={ambientSeamless ? 'true' : undefined}
      // focusable, so a click on the picture puts the focus, and with it the shortcuts, inside the player
      tabIndex={shortcuts === 'player' ? -1 : undefined}
    >
      <Overlay onSubtitleRef={onSubtitleRef} subtitleOverlay={subtitleOverlay} />
      {overlayItems(overlay).map(({ key, item }) => (
        <div key={key} css={overlayItemStyle}>{item}</div>
      ))}
      <StatsOverlay activeLayer={activeLayer} />
      {controls === false ? null : (
        <HostKeepsFullscreen value={!!fullscreen}>
          <TooltipLayerContext.Provider value={tooltipLayer}>
            <ControlBar shortcuts={shortcuts} root={root} fullscreen={fullscreen} episodeNavigation={episodeNavigation} sourceSwitch={sourceSwitch} />
          </TooltipLayerContext.Provider>
        </HostKeepsFullscreen>
      )}
      <div
        className='tooltips'
        ref={setTooltipLayer}
        style={hideUI ? { opacity: '0', visibility: 'hidden' } : undefined}
      />
      {/* Not tied to `hideUI`: it says what to do next, and it is on screen for nine seconds. */}
      <BurnInHint />
      <SkipChapter endingOffered={endingOffered} />
      {holdSpeedActive ? (
        <div className='gesture-pill' role='status' aria-live='polite'>
          <FastForward aria-hidden='true' />
          <span>{format(LABELS.speed, { rate: number(HOLD_RATE) })}</span>
        </div>
      ) : statusToast ? (
        <div className='gesture-pill status-toast' role='status' aria-live='polite'>
          <span>{statusToast}</span>
        </div>
      ) : null}
      {seekFeedback ? (
        <div className={`gesture-seek ${seekFeedback.side}`} role='status' aria-live='polite'>
          <span>{seekFeedback.delta > 0 ? `+${seekFeedback.delta}s` : `${seekFeedback.delta}s`}</span>
        </div>
      ) : null}
      {draggingSubtitle ? (
        <div className="subtitle-drop-hint">
          <span>{format(LABELS.dropSubtitleHint)}</span>
        </div>
      ) : null}
      {passThrough?.armed && root.current
        ? (
          <div
            className='pass-through'
            style={{ clipPath: holeAt(passThrough.armed, root.current.getBoundingClientRect()) }}
            onPointerOver={passThrough.disarm}
          />
        )
        : null}
      <div
        ref={videoWheel}
        className="video"
        data-local={onVideoRef ? '' : undefined}
        onClick={onVideoClick}
        onDoubleClick={onVideoDoubleClick}
        onPointerDown={onVideoPointerDown}
        onPointerMove={onVideoPointerMove}
        onPointerUp={onVideoPointerEnd}
        onPointerCancel={onVideoPointerEnd}
        onContextMenu={onVideoContextMenu}
      >
        {ambientBars
          ? (
            <AmbientBars
              video={ambientBars.video}
              enabled={ambientBars.enabled}
              fullscreen={activeFullscreen}
              inWindow={inWindow}
              fullPage={ambientBars.fullPage}
              reducedMotion={ambientBars.reducedMotion}
              hasFrame={ambientBars.hasFrame}
              fillMode={ambientBars.fillMode}
            />
          )
          : null}
        {onVideoRef ? <OwnVideo onVideoRef={onVideoRef} /> : null}
        {children}
      </div>
    </div>
  )
}

export default Chrome
