import { HAND_OVER_MS } from './picture-in-picture'

type DocumentPictureInPictureApi = {
  requestWindow: (options?: { width?: number, height?: number }) => Promise<Window>
}

const apiOf = (view: Window) =>
  (view as Window & { documentPictureInPicture?: DocumentPictureInPictureApi }).documentPictureInPicture

/**
 * Whether `view` can open a Document Picture-in-Picture window.
 *
 * The API is exposed inside iframes too, same origin or not, and `requestWindow` always rejects there with
 * "only allowed from a top-level browsing context" (Chromium 151, 2026-12-01), so only a top level window qualifies.
 */
export const canOpenDocumentPictureInPicture = (view: Window | undefined = typeof window === 'undefined' ? undefined : window) => {
  if (!view || typeof apiOf(view)?.requestWindow !== 'function') return false
  try {
    return view.top === view
  } catch {
    return false
  }
}

export type DocumentPictureInPictureWindow = {
  window: Window
  /**
   * Puts `stage` in the window, in place of the element it held before, and calls `onClose` once when the
   * window closes, whoever closes it. `onClose` is where `stage` goes back to its page: the window takes it
   * with it otherwise.
   */
  hold: (stage: HTMLElement, onClose: () => void) => void
  close: () => void
  readonly closed: boolean
}

// The window holds the player and nothing else, so the page's own rules for its html and body give way.
const BASE_STYLE = `html, body {
  margin: 0 !important; padding: 0 !important; width: 100% !important; height: 100% !important;
  overflow: hidden !important; background: #000 !important;
}`

const ruleCount = (sheet: CSSStyleSheet | null) => {
  try {
    return sheet ? sheet.cssRules.length : -1
  } catch {
    return -1
  }
}

const sheetText = (sheet: CSSStyleSheet | null) => {
  try {
    return sheet ? Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n') : undefined
  } catch {
    return undefined
  }
}

/**
 * Copies the page's stylesheets into the window and keeps them current.
 *
 * Emotion's production mode adds rules with `insertRule`, which changes no node in the page, and a menu opened for the
 * first time in the window brings rules nobody copied yet. Emotion inserts a component's rules before React commits
 * its nodes, so a change in the window is when to look again, and a poll catches the rest. A sheet is copied again
 * only when its rule count changes, which is how Emotion grows one. The poll is on the window's own timer: the page's
 * are throttled while it is minimized, and the window is what is on screen.
 */
const mirrorStyles = (view: Window, pip: Window) => {
  const source = view.document
  const target = pip.document
  const copies = new Map<CSSStyleSheet, { copy: HTMLElement, rules: number }>()
  const base = Object.assign(target.createElement('style'), { textContent: BASE_STYLE })
  const adopted = target.createElement('style')
  let order: HTMLElement[] = []

  const copyOf = (sheet: CSSStyleSheet) => {
    const known = copies.get(sheet)
    const media = sheet.media.mediaText
    // Linked again rather than copied, so its own relative URLs still resolve against it; the window loads it from
    // the cache.
    if (sheet.href) {
      if (known) return known.copy
      const link = Object.assign(target.createElement('link'), { rel: 'stylesheet', href: sheet.href })
      if (media) link.media = media
      copies.set(sheet, { copy: link, rules: 0 })
      return link
    }
    const rules = ruleCount(sheet)
    if (known && known.rules === rules) return known.copy
    const copy = known?.copy ?? Object.assign(target.createElement('style'), media ? { media } : {})
    const text = sheetText(sheet) ?? ''
    if (copy.textContent !== text) copy.textContent = text
    copies.set(sheet, { copy, rules })
    return copy
  }

  const sync = () => {
    const next: HTMLElement[] = [base]
    const present = new Set<CSSStyleSheet>()
    // In the page's order, which decides between two rules of the same specificity. A sheet the page switched off,
    // an alternate one among them, stays off. A rewritten style element brings a new sheet, so it is copied again.
    for (const sheet of Array.from(source.styleSheets)) {
      if (sheet.disabled) continue
      present.add(sheet)
      next.push(copyOf(sheet))
    }
    for (const [sheet, { copy }] of copies) {
      if (present.has(sheet)) continue
      copy.remove()
      copies.delete(sheet)
    }
    // a constructed sheet cannot be shared with another document, so its rules travel as text
    const adoptedText = Array.from(source.adoptedStyleSheets ?? [], (sheet) => sheetText(sheet) ?? '').join('\n')
    if (adopted.textContent !== adoptedText) adopted.textContent = adoptedText
    next.push(adopted)
    if (next.length === order.length && next.every((copy, index) => copy === order[index])) return
    target.head.append(...next)
    order = next
  }

  sync()
  const timer = pip.setInterval(sync, 250)
  let queued = false
  const observer = new MutationObserver(() => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      sync()
    })
  })
  observer.observe(target.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
  return () => {
    pip.clearInterval(timer)
    observer.disconnect()
  }
}

/**
 * Opens a Document Picture-in-Picture window from `view`, which must be the window whose document the element
 * moved into it comes from: Chromium keeps a media element playing across a move between a page and its own
 * picture in picture window, and resets one moved into any other document, MediaSource closed and
 * `MEDIA_ERR_SRC_NOT_SUPPORTED` (Chromium 151, 2026-12-01).
 *
 * Needs the click's activation, like any `requestWindow`.
 */
export const openDocumentPictureInPicture = async (
  view: Window,
  size: { width: number, height: number },
): Promise<DocumentPictureInPictureWindow> => {
  const api = apiOf(view)
  if (!api) throw new Error('Document Picture-in-Picture is not available here')
  const pip = await api.requestWindow(size)
  const stopStyles = mirrorStyles(view, pip)
  let held: { stage: HTMLElement, onClose: () => void } | undefined
  let closed = false

  const end = () => {
    if (closed) return
    closed = true
    stopStyles()
    view.removeEventListener('pagehide', close)
    const last = held
    held = undefined
    last?.onClose()
  }
  // `end` first, so the stage is back in its page before the window's document goes away
  const close = () => {
    end()
    pip.close()
  }
  pip.addEventListener('pagehide', end, { once: true })
  view.addEventListener('pagehide', close, { once: true })

  return {
    window: pip,
    hold: (stage, onClose) => {
      if (closed) return onClose()
      if (held && held.stage !== stage) held.stage.remove()
      held = { stage, onClose }
      pip.document.body.append(stage)
    },
    close,
    get closed() { return closed },
  }
}

/**
 * Has a video play, and change its volume, in a window that nobody has pressed anything in yet. For sound the window is a page of its own to
 * Chromium, and the press that opened it does not count there: `play()` is refused, and a film whose volume or `muted` changes is paused, with no
 * error (151, 2026-12-26). The page has had its press, so each of these happens there, with the video back in the window before anything is drawn.
 */
export const borrowPress = (video: HTMLVideoElement) => {
  const inPage = <T>(act: () => T) => {
    const { ownerDocument, parentNode, nextSibling } = video
    if (ownerDocument === document || !parentNode || ownerDocument.defaultView?.navigator.userActivation.hasBeenActive) return act()
    document.body.append(video)
    try {
      return act()
    } finally {
      parentNode.insertBefore(video, nextSibling)
    }
  }
  const own = Object.getOwnPropertyDescriptors(HTMLMediaElement.prototype)
  const settable = ({ get, set }: PropertyDescriptor) => ({
    configurable: true, get, set: (value: unknown) => inPage(() => set!.call(video, value)),
  })
  Object.defineProperties(video, {
    play: { configurable: true, value: () => inPage(() => own.play.value!.call(video)) },
    muted: settable(own.muted),
    volume: settable(own.volume),
  })
  return () => {
    for (const name of ['play', 'muted', 'volume']) Reflect.deleteProperty(video, name)
  }
}

let handedOver: { pip: DocumentPictureInPictureWindow, cancel: () => void } | undefined

/**
 * Keeps a window whose player went away open for `HAND_OVER_MS`, for the next player mounted in the page to take:
 * an app that replaces the player for the next episode keeps the window with no click, which a new window would
 * need. Closed if nobody takes it.
 */
export const handOverDocumentPictureInPicture = (pip: DocumentPictureInPictureWindow) => {
  if (handedOver?.pip !== pip) handedOver?.pip.close()
  handedOver?.cancel()
  const timer = setTimeout(() => {
    handedOver = undefined
    pip.close()
  }, HAND_OVER_MS)
  handedOver = { pip, cancel: () => clearTimeout(timer) }
}

/** The window a replaced player left, if it is still open. */
export const takeOverDocumentPictureInPicture = () => {
  const held = handedOver
  handedOver = undefined
  held?.cancel()
  return held && !held.pip.closed ? held.pip : undefined
}
