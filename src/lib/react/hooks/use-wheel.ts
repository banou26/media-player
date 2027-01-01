import { useEffect, useRef } from 'react'

/** A notch of a mouse wheel in pixels, as Chrome has it on Windows. */
const NOTCH = 100
const PAUSE_MS = 200

const insideScrollable = (target: EventTarget | null, boundary: HTMLElement): boolean => {
  let node = target instanceof Element ? target : null
  while (node && node !== boundary) {
    if (node.scrollHeight > node.clientHeight) {
      const overflow = node.ownerDocument.defaultView?.getComputedStyle(node).overflowY
      if (overflow === 'auto' || overflow === 'scroll') return true
    }
    node = node.parentElement
  }
  return false
}

type WheelHandlers = {
  onStep: ((direction: 1 | -1, event: WheelEvent) => void) | null
  shouldHandle: ((event: WheelEvent) => boolean) | undefined
}

// Keep the ref callback factory at module scope so its closure only retains the mutable handlers bag
// (which cleanup clears) rather than sharing a V8 context with the hook's render parameters.
const createWheelRef = (handlers: WheelHandlers) => (element: HTMLElement | null) => {
  if (!element) return
  let turned = 0
  let last = -Infinity
  let lastShift = false
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey) return
    if (insideScrollable(event.target, element)) return
    // `deltaMode` comes first: Firefox tells a page that has not read it the lines of a mouse wheel in pixels
    const { deltaMode, deltaX, deltaY, timeStamp, shiftKey } = event
    const delta = shiftKey && Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY
    if (!shiftKey && Math.abs(deltaX) >= Math.abs(deltaY)) return
    if (delta === 0) return
    if (handlers.shouldHandle && !handlers.shouldHandle(event)) return
    event.preventDefault()
    if (shiftKey !== lastShift) {
      turned = 0
      lastShift = shiftKey
    }
    const direction = delta < 0 ? 1 : -1
    if (turned * direction < 0) turned = 0
    // on a Mac a notch turned slowly is a few pixels, so what follows a pause is a step whatever its size
    turned += deltaMode || timeStamp - last > PAUSE_MS ? direction : -delta / NOTCH
    last = timeStamp
    if (Math.abs(turned) < 1) return
    turned %= 1
    handlers.onStep?.(direction, event)
  }
  element.addEventListener('wheel', onWheel, { passive: false })
  return () => element.removeEventListener('wheel', onWheel)
}

/**
 * The ref of an element over which a wheel steps something, up (1) or down (-1), by a step for each notch. A touchpad
 * sends dozens of small events for one move of the fingers, which take a step together for as far as a notch goes.
 */
export const useWheel = (
  onStep: (direction: 1 | -1, event: WheelEvent) => void,
  shouldHandle?: (event: WheelEvent) => boolean,
) => {
  const handlersRef = useRef<WheelHandlers | null>(null)
  if (!handlersRef.current) handlersRef.current = { onStep, shouldHandle }
  handlersRef.current.onStep = onStep
  handlersRef.current.shouldHandle = shouldHandle

  const refCallbackRef = useRef<((element: HTMLElement | null) => (() => void) | undefined) | null>(null)
  if (!refCallbackRef.current) refCallbackRef.current = createWheelRef(handlersRef.current)

  useEffect(() => {
    const handlers = handlersRef.current!
    handlers.onStep = onStep
    handlers.shouldHandle = shouldHandle
    return () => {
      handlers.onStep = null
      handlers.shouldHandle = undefined
    }
  })

  return refCallbackRef.current
}
