import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, RefObject } from 'react'

import { useCallback, useEffect, useRef, useState } from 'react'

export type UseDragValueOptions = {
  /** The element the fraction is measured across. */
  ref: RefObject<HTMLElement | null>
  /** Called with a 0..1 fraction on press and on every move, and once more on release. */
  onChange: (fraction: number) => void
  orientation?: 'horizontal' | 'vertical'
  disabled?: boolean
  /** What the element is to a screen reader. */
  slider: {
    label: string
    min: number
    max: number
    now: number
    text: string
    /** What an arrow key does on it, which is also how a screen reader on a phone moves it. Without one the shortcuts act. */
    onStep?: (direction: 1 | -1) => void
  }
}

const STEPS: Readonly<Record<string, 1 | -1>> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }

/** Press-and-drag over an element, reported as a 0..1 fraction, and the element as a slider for keys and screen readers. */
export const useDragValue = ({ ref, onChange, orientation = 'horizontal', disabled = false, slider }: UseDragValueOptions) => {
  const [dragging, setDragging] = useState(false)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const activePointer = useRef<number | null>(null)
  // focused by a press, after which the arrows are still those of the shortcuts
  const pressed = useRef(false)

  const fractionFor = useCallback((clientX: number, clientY: number) => {
    const element = ref.current
    if (!element) return 0
    const { left, right, top, bottom } = element.getBoundingClientRect()
    const fraction = orientation === 'horizontal'
      ? (clientX - left) / (right - left)
      // a vertical track fills upwards, so the top of the box is 1
      : (bottom - clientY) / (bottom - top)
    return Math.min(Math.max(fraction, 0), 1)
  }, [ref, orientation])

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (disabled || event.button > 0) return
    // Do not add preventDefault or stopPropagation here. The first kills the compatibility mouse
    // events the seek preview runs on, the second keeps the press from reaching the document
    // listeners that close the popover and refresh the auto-hide timer.
    activePointer.current = event.pointerId
    pressed.current = true
    // Throws NotFoundError for a pointer id that is not active, and an exception here would abandon
    // the gesture before it records anything. Capture is an optimisation for tracking outside the
    // element, never a requirement.
    try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch {}
    setDragging(true)
    onChangeRef.current(fractionFor(event.clientX, event.clientY))
  }, [disabled, fractionFor])

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (activePointer.current !== event.pointerId) return
    onChangeRef.current(fractionFor(event.clientX, event.clientY))
  }, [fractionFor])

  const endDrag = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (activePointer.current !== event.pointerId) return
    activePointer.current = null
    try { event.currentTarget.releasePointerCapture?.(event.pointerId) } catch {}
    setDragging(false)
  }, [])

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const direction = STEPS[event.key]
    if (!direction || !slider.onStep || pressed.current || event.ctrlKey || event.metaKey || event.altKey) return
    // or the shortcuts would skip and change the volume as well
    event.stopPropagation()
    event.preventDefault()
    slider.onStep(direction)
  }

  useEffect(() => {
    if (!disabled) return
    activePointer.current = null
    setDragging(false)
  }, [disabled])

  return {
    dragging,
    /** Spread onto the element that owns the gesture. */
    handlers: {
      role: 'slider',
      tabIndex: 0,
      'aria-label': slider.label,
      'aria-valuemin': slider.min,
      'aria-valuemax': slider.max,
      'aria-valuenow': slider.now,
      'aria-valuetext': slider.text,
      onKeyDown,
      onBlur: () => { pressed.current = false },
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      // without this the browser scrolls the page instead of moving the slider
      style: { touchAction: 'none' as const },
    },
  }
}
