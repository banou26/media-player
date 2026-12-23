import { useEffect, useRef } from 'react'

import { usePlayerWindow } from '../player-window'

/** Not among the types of the DOM. */
type Watching = { CloseWatcher?: new () => EventTarget & { destroy: () => void } }

/**
 * Has Back on a phone, by its button or by a swipe, call `close` rather than leave the page, for as long as `open` names
 * something. A new name counts as opened after all that is open by then, such as a dialog.
 *
 * Only for a finger: a computer has no Back that a page hears of first, and there the browser takes Escape for it.
 */
export const useBack = (open: string | false, close: () => void) => {
  const view: Window & Watching = usePlayerWindow()
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    if (!open || !view.CloseWatcher || !view.matchMedia('(pointer: coarse)').matches) return
    const watcher = new view.CloseWatcher()
    watcher.addEventListener('close', () => latest.current())
    return () => watcher.destroy()
  }, [open, view])
}
