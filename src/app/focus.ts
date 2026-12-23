import { useEffect } from 'react'

// `:focus-visible` does not tell: in Safari it holds for every focus by script, after a click or a touch too
let byKeys = true

/**
 * Moves the focus to where a person who works with keys goes on. It stays where it is after a click or a touch, for
 * someone whose Space is not meant to press anything.
 */
export const refocus = (element?: Element | null) => {
  if (!byKeys || !(element instanceof HTMLElement) || element === document.activeElement) return
  element.focus({ preventScroll: true })
  element.scrollIntoView({ block: 'nearest' })
}

const isThere = (element: Element) => element.isConnected && element.checkVisibility()

/**
 * What a key has pressed can be gone afterwards, as an entry taken out of a list is, or a button of the player whose film
 * gave way to the next one. Then the same button of what came instead has the focus, or else what is next to its place.
 */
export const useSteadyFocus = () => {
  useEffect(() => {
    let last: { region: Element, stops: Element[], index: number, label: string } | undefined
    const note = ({ target }: FocusEvent) => {
      last = undefined
      if (!(target instanceof Element) || !target.matches(':focus-visible')) return
      const region = target.closest('.browser, .queue, .stage')
      if (!region) return
      // the page's buttons beside a player in a window of its own go with that window
      const near = target.closest('.media-player-frame') ?? region
      const stops = [...near.querySelectorAll('button:enabled, [tabindex="0"]')].filter(isThere)
      const index = stops.indexOf(target)
      if (index >= 0) last = { region, stops, index, label: target.ariaLabel ?? '' }
    }
    const look = () => {
      if (!last || document.activeElement !== document.body || !isThere(last.region)) return
      const { region, stops, index, label } = last
      // left with the mouse, and still there
      if (isThere(stops[index])) return
      refocus(region.querySelector(`[aria-label="${CSS.escape(label)}"]`)
        ?? stops.slice(index).find(isThere) ?? stops.slice(0, index).findLast(isThere) ?? region.querySelector('button.play'))
    }
    const observer = new MutationObserver(look)
    observer.observe(document.querySelector('.player-app')!, { childList: true, subtree: true })
    const stopped = new AbortController()
    const options = { capture: true, signal: stopped.signal }
    document.addEventListener('focusin', note, options)
    document.addEventListener('pointerdown', () => { byKeys = false }, options)
    document.addEventListener('keydown', ({ altKey, ctrlKey, metaKey }) => {
      if (!altKey && !ctrlKey && !metaKey) byKeys = true
    }, options)
    return () => {
      observer.disconnect()
      stopped.abort()
    }
  }, [])
}
