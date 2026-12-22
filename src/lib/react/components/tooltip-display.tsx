/// <reference types="@emotion/react/types/css-prop" />
import type { ReactNode } from 'react'

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { css } from '@emotion/react'

import { fonts } from '../../utils/fonts'
import { usePlayerWindow } from '../player-window'
import { TooltipLayerContext } from '../tooltip-layer'

export { TooltipLayerContext } from '../tooltip-layer'

export enum buttonSize {
  sm = 'sm',
  md = 'md',
  lg = 'lg',
}

export type TooltipPlace =
  | 'top'
  | 'top-start'
  | 'top-end'
  | 'bottom'
  | 'bottom-start'
  | 'bottom-end'
  | 'left'
  | 'right'

const style = (size: buttonSize) => css`
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
  display: flex;
  justify-content: flex-start;

  background-color: #222;
  color: #fff;
  opacity: 0.9;
  font-size: 90%;
  width: max-content;
  /* Keeps multi-line tooltips bounded inside narrow players and Document Picture-in-Picture windows. */
  max-width: min(calc(26 * var(--mp-unit)), calc(100% - calc(1.2 * var(--mp-unit))));
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: start;

  border-radius: calc(0.4 * var(--mp-unit));
  user-select: none;

  * {
    ${fonts.bMedium.regular}
    /* a label reads in its own direction, though the player around it stays left to right */
    unicode-bidi: plaintext;
  }

  ${size === buttonSize.sm && css`
    padding: calc(0.4 * var(--mp-unit));
  `}
  ${size === buttonSize.md && css`
    padding: calc(0.6 * var(--mp-unit));
  `}
  ${size === buttonSize.lg && css`
    padding: calc(1.2 * var(--mp-unit));
  `}
`

type PointerTracker = { x: number, y: number, anchors: number, onMove: (event: PointerEvent) => void }

/**
 * Where the pointer is in each player window, shared by every anchor rather than tracked once per tooltip.
 *
 * The chrome mounts eight of these, and each only needs to answer one question at one moment, so a
 * single refcounted listener answers it for each window. Installed on the first mount rather than at
 * module scope, so importing this library still does nothing to the document.
 */
const pointers = new WeakMap<Window, PointerTracker>()

const getPointer = (view: Window) => pointers.get(view)

const watchPointer = (view: Window) => {
  let tracker = pointers.get(view)
  if (!tracker) {
    const next: PointerTracker = {
      x: -1,
      y: -1,
      anchors: 0,
      onMove: (event: PointerEvent) => {
        next.x = event.clientX
        next.y = event.clientY
      },
    }
    tracker = next
    pointers.set(view, tracker)
  }
  if (tracker.anchors++ === 0) {
    view.addEventListener('pointermove', tracker.onMove, { capture: true, passive: true })
  }
  return () => {
    if (--tracker.anchors === 0) {
      view.removeEventListener('pointermove', tracker.onMove, { capture: true })
    }
  }
}

const placeChip = (
  anchor: DOMRect,
  layer: DOMRect,
  chip: DOMRect,
  place: TooltipPlace,
  offset: number,
) => {
  const anchorLeft = anchor.left - layer.left
  const anchorRight = anchor.right - layer.left
  const anchorTop = anchor.top - layer.top
  const anchorBottom = anchor.bottom - layer.top

  const padX = Math.max(0, Math.min(4, (layer.width - chip.width) / 2))
  const padY = Math.max(0, Math.min(4, (layer.height - chip.height) / 2))

  let x: number
  let y: number

  if (place === 'left' || place === 'right') {
    y = anchorTop + (anchor.height - chip.height) / 2
    const leftX = anchorLeft - offset - chip.width
    const rightX = anchorRight + offset
    if (place === 'left') {
      x = leftX < padX && rightX + chip.width <= layer.width - padX ? rightX : leftX
    } else {
      x = rightX + chip.width > layer.width - padX && leftX >= padX ? leftX : rightX
    }
  } else {
    const isBottom = place === 'bottom' || place === 'bottom-start' || place === 'bottom-end'
    const topY = anchorTop - offset - chip.height
    const bottomY = anchorBottom + offset
    if (isBottom) {
      y = bottomY + chip.height > layer.height - padY && topY >= padY ? topY : bottomY
    } else {
      y = topY < padY && bottomY + chip.height <= layer.height - padY ? bottomY : topY
    }

    if (place === 'top-start' || place === 'bottom-start') {
      x = anchorLeft
    } else if (place === 'top-end' || place === 'bottom-end') {
      x = anchorRight - chip.width
    } else {
      x = anchorLeft + (anchor.width - chip.width) / 2
    }
  }

  const maxX = Math.max(padX, layer.width - chip.width - padX)
  const maxY = Math.max(padY, layer.height - chip.height - padY)
  return {
    x: Math.round(Math.min(Math.max(x, padX), maxX)),
    y: Math.round(Math.min(Math.max(y, padY), maxY)),
  }
}

/** Whether the host page keeps the player's fullscreen: the `fullscreen` prop, or a mirror that took it over. */
export const HostKeepsFullscreen = createContext(false)

interface TooltipDisplayProps {
  id: string
  toolTipText: ReactNode
  text: ReactNode
  delayShow?: number
  closeDelay?: number
  offset?: number
  tooltipPlace?: TooltipPlace
  size?: buttonSize
  disabled?: boolean
}

export const TooltipDisplay = ({
  id,
  toolTipText,
  text,
  delayShow = 0,
  closeDelay = 0,
  offset = 20,
  tooltipPlace = 'top',
  disabled = false,
  size = buttonSize.md,
}: TooltipDisplayProps) => {
  const anchor = useRef<HTMLDivElement>(null)
  const chip = useRef<HTMLDivElement>(null)
  const showTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [open, setOpen] = useState(false)
  const hostKeepsFullscreen = useContext(HostKeepsFullscreen)
  const tooltipLayer = useContext(TooltipLayerContext)
  const view = usePlayerWindow()

  const clearTimers = () => {
    clearTimeout(showTimer.current)
    clearTimeout(closeTimer.current)
    showTimer.current = undefined
    closeTimer.current = undefined
  }

  useEffect(() => () => clearTimers(), [])

  useEffect(() => {
    clearTimers()
    setOpen(false)
  }, [disabled, view])

  /**
   * Close on a fullscreen transition, unless the pointer really is still on the anchor.
   *
   * Going fullscreen relays the whole chrome out from under a pointer that never moved, and the
   * browser recomputes the hover chain for that SILENTLY: the :hover flag flips a frame later, so
   * the grey pill corrects itself in about 14ms, but no boundary event is dispatched at all.
   *
   * Scoped to the fullscreen transition on purpose: the same layout move made by ordinary CSS does
   * dispatch mouseout and closes the chip by itself, so no other reflow needs this and widening it
   * would only add ways to close a tooltip that should be open.
   *
   * Tested against the anchor's rect rather than closed outright, because a player that already
   * fills the window moves nothing, and the tooltip under the pointer is then legitimately open.
   * The rect is already the post-transition one when fullscreenchange fires, where matches(':hover')
   * is not, which is why the pointer is tracked rather than asked for.
   *
   * A host that keeps the fullscreen fullscreens an element of its own document, so a player in a
   * frame hears no fullscreenchange (measured 2026-10-26, Chromium) and the chip stayed through any
   * later pointer move. Its window resizes with the frame, after the move, so that is what this
   * listens to then.
   */
  useEffect(() => {
    const untrack = watchPointer(view)
    const doc = view.document
    const closeIfPointerLeft = () => {
      const element = anchor.current
      if (!element) return
      const pointer = getPointer(view)
      const { left, right, top, bottom } = element.getBoundingClientRect()
      if (pointer && pointer.x >= left && pointer.x < right && pointer.y >= top && pointer.y < bottom) return
      clearTimers()
      setOpen(false)
    }
    // webkit's own name as well, the way @videojs/core's fullscreen feature listens for both. Typed
    // as string so the prefixed name checks against the DOM lib's event map.
    const changeEvents: string[] = ['fullscreenchange', 'webkitfullscreenchange']
    for (const type of changeEvents) doc.addEventListener(type, closeIfPointerLeft)
    if (hostKeepsFullscreen) view.addEventListener('resize', closeIfPointerLeft)
    return () => {
      untrack()
      for (const type of changeEvents) doc.removeEventListener(type, closeIfPointerLeft)
      view.removeEventListener('resize', closeIfPointerLeft)
    }
  }, [hostKeepsFullscreen, view])

  const shown = open && !disabled && !!tooltipLayer

  useLayoutEffect(() => {
    const anchorElement = anchor.current
    const chipElement = chip.current
    if (!shown || !anchorElement || !chipElement || !tooltipLayer) return
    const syncPosition = () => {
      const { x, y } = placeChip(
        anchorElement.getBoundingClientRect(),
        tooltipLayer.getBoundingClientRect(),
        chipElement.getBoundingClientRect(),
        tooltipPlace,
        offset,
      )
      chipElement.style.left = `${x}px`
      chipElement.style.top = `${y}px`
    }
    syncPosition()
    view.addEventListener('resize', syncPosition)
    return () => view.removeEventListener('resize', syncPosition)
  }, [shown, tooltipLayer, tooltipPlace, offset, toolTipText, view])

  // a browser follows a tap with a mouseover, and no mouse ever leaves to close what that opens
  const tapped = useRef(false)
  const onPointerOver = (event: React.PointerEvent<HTMLDivElement>) => { tapped.current = event.pointerType === 'touch' }

  const onMouseOver = (event: React.MouseEvent<HTMLDivElement>) => {
    if (disabled || tapped.current) return
    const related = event.relatedTarget as Node | null
    if (related && event.currentTarget.contains(related)) return
    clearTimeout(closeTimer.current)
    closeTimer.current = undefined
    if (delayShow > 0) {
      clearTimeout(showTimer.current)
      showTimer.current = setTimeout(() => {
        showTimer.current = undefined
        setOpen(true)
      }, delayShow)
    } else {
      setOpen(true)
    }
  }

  const onMouseOut = (event: React.MouseEvent<HTMLDivElement>) => {
    const related = event.relatedTarget as Node | null
    if (related && event.currentTarget.contains(related)) return
    clearTimeout(showTimer.current)
    showTimer.current = undefined
    if (closeDelay > 0) {
      clearTimeout(closeTimer.current)
      closeTimer.current = setTimeout(() => {
        closeTimer.current = undefined
        setOpen(false)
      }, closeDelay)
    } else {
      setOpen(false)
    }
  }

  return (
    <>
      <div
        ref={anchor}
        data-tooltip-id={id}
        onPointerOver={onPointerOver}
        onMouseOver={onMouseOver}
        onMouseOut={onMouseOut}
      >
        {text}
      </div>
      {shown && createPortal(
        <div
          ref={chip}
          id={id}
          role='tooltip'
          className='mp-tooltip'
          css={style(size)}
        >
          {toolTipText}
        </div>,
        tooltipLayer,
      )}
    </>
  )
}

export default TooltipDisplay
