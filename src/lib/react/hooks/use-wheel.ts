import { useCallback, useRef } from 'react'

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

/**
 * The ref of an element over which a wheel steps something, up (1) or down (-1), by a step for each notch. A touchpad
 * sends dozens of small events for one move of the fingers, which take a step together for as far as a notch goes.
 */
export const useWheel = (
  onStep: (direction: 1 | -1, event: WheelEvent) => void,
  shouldHandle?: (event: WheelEvent) => boolean,
) => {
  const latest = useRef(onStep)
  latest.current = onStep
  const latestGuard = useRef(shouldHandle)
  latestGuard.current = shouldHandle
  return useCallback((element: HTMLElement | null) => {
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
      if (latestGuard.current && !latestGuard.current(event)) return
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
      latest.current(direction, event)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [])
}
