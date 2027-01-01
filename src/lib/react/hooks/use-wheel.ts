import { useCallback, useRef } from 'react'

/** A notch of a mouse wheel in pixels, as Chrome has it on Windows. */
const NOTCH = 100
const PAUSE_MS = 200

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
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return
      // `deltaMode` comes first: Firefox tells a page that has not read it the lines of a mouse wheel in pixels
      const { deltaMode, deltaX, deltaY, timeStamp } = event
      if (Math.abs(deltaX) >= Math.abs(deltaY)) return
      if (latestGuard.current && !latestGuard.current(event)) return
      event.preventDefault()
      const direction = deltaY < 0 ? 1 : -1
      if (turned * direction < 0) turned = 0
      // on a Mac a notch turned slowly is a few pixels, so what follows a pause is a step whatever its size
      turned += deltaMode || timeStamp - last > PAUSE_MS ? direction : -deltaY / NOTCH
      last = timeStamp
      if (Math.abs(turned) < 1) return
      turned %= 1
      latest.current(direction, event)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [])
}
