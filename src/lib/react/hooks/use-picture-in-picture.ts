import { shownSize } from '../../engine/picture'
import type { PictureInPictureController, PictureInPictureMode } from '../../engine'
import type { DocumentPictureInPictureWindow } from '../../engine/document-picture-in-picture'

import { borrowPress } from '@banou/ponyfill/media-element'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'

import { createPictureInPicture, pictureInPictureMode } from '../../engine'
import {
  canOpenDocumentPictureInPicture,
  handOverDocumentPictureInPicture,
  openDocumentPictureInPicture,
  takeOverDocumentPictureInPicture,
} from '../../engine/document-picture-in-picture'

export type PictureInPicture = {
  /** null when nothing here can work, and the chrome then offers no control at all. */
  toggle: (() => void) | null
  /**
   * `document` moves the whole player, controls and subtitles included, into a Document Picture-in-Picture window.
   * The other two composite the subtitles into the picture, for browsers without one and for a player in a frame,
   * where it cannot open.
   */
  mode: PictureInPictureMode | 'document' | null
  /** Burn-in only. True while the composite is the picture on screen. */
  burnedIn: boolean
  /** Document mode only. The window the player is in while one is open. */
  window: Window | null
}

/** Wide enough for the control bar, at the video's shape. */
const WINDOW_WIDTH = 560

/**
 * Picture in picture, with the subtitles in it.
 *
 * Given a `stage`, and on a top level page of a browser that has Document Picture-in-Picture (Chromium on a desktop),
 * the stage moves into such a window and comes back when it closes. Everything in it goes along, so the controls and
 * the subtitles work there as they do in the page. The stage has to hold the player's video, and its parent is where
 * it comes back to and whose styles it takes along: its classes, its `--mp-unit` and `--mp-font-family`, its
 * direction and its language. Its content must be rendered through a portal into it, or React hears no event from
 * that window. A style that reaches the content through the page's other ancestors does not apply in the window.
 *
 * Otherwise, two shapes, because two kinds of browser. Where the W3C API exists this opens a real window off a hidden
 * mirror. Where it does not, and the engine is Gecko, the same composite becomes the picture in the page so that the
 * BROWSER'S own picture in picture control carries the subtitles with it, which it otherwise cannot: it takes a video
 * element, and the subtitles live on a canvas above one.
 *
 * The second argument is the subtitle LAYER, not that canvas. From jassub 2 the canvas belongs to the renderer and is
 * replaced on every pipeline rebuild, so only the layer lives long enough to hold.
 */
export const usePictureInPicture = (
  video: HTMLVideoElement | null,
  /** The subtitle layer, not the canvas: see `PictureInPictureOptions.subtitles`. */
  subtitles: HTMLElement | null,
  /**
   * Opts in to the document mode, decided on the first render: undefined keeps the composite, null is a stage not
   * mounted yet. It comes back as the first child of its parent.
   */
  stage?: HTMLElement | null,
): PictureInPicture => {
  const controller = useRef<PictureInPictureController | null>(null)
  const [burnedIn, setBurnedIn] = useState(false)
  // Detected once. It cannot change for the life of the document, and recomputing it per render
  // would churn the identity of everything downstream.
  const [mode] = useState<PictureInPicture['mode']>(() =>
    stage !== undefined && canOpenDocumentPictureInPicture() ? 'document' : pictureInPictureMode())

  useEffect(() => {
    if (!video || !subtitles || !mode || mode === 'document') return
    const instance = createPictureInPicture({
      video,
      subtitles,
      mode,
      onBurnedInChange: setBurnedIn,
    })
    controller.current = instance
    return () => {
      instance.destroy()
      controller.current = null
      setBurnedIn(false)
    }
  }, [video, subtitles, mode])

  const [held, setHeld] = useState<DocumentPictureInPictureWindow | null>(null)
  const heldRef = useRef<DocumentPictureInPictureWindow | null>(null)
  const opening = useRef(false)
  const videoRef = useRef(video)
  videoRef.current = video
  // Read while the stage is still in its page: an effect run again (StrictMode, Activity) finds it in the window.
  const home = useRef<{ parent: HTMLElement | null, className: string } | null>(null)

  const put = useCallback((pip: DocumentPictureInPictureWindow, element: HTMLElement) => {
    if (!home.current || element.ownerDocument !== pip.window.document) {
      const parent = element.parentElement
      home.current = { parent, className: element.className }
      if (parent) {
        const style = getComputedStyle(parent)
        element.className = `${parent.className} ${element.className}`
        for (const name of ['--mp-unit', '--mp-font-family']) {
          const value = style.getPropertyValue(name).trim()
          if (value) element.style.setProperty(name, value)
        }
        element.dir = style.direction
        const lang = parent.closest('[lang]')?.getAttribute('lang')
        if (lang) element.lang = lang
      }
    }
    const { parent, className } = home.current
    heldRef.current = pip
    pip.hold(element, () => {
      element.className = className
      element.removeAttribute('style')
      element.removeAttribute('dir')
      element.removeAttribute('lang')
      parent?.prepend(element)
      home.current = null
      if (heldRef.current === pip) heldRef.current = null
      setHeld((current) => (current === pip ? null : current))
    })
    setHeld(pip)
  }, [])

  useLayoutEffect(() => video && held ? borrowPress(video) : undefined, [video, held])

  // A window the player before this one left, when an app replaces the player for the next episode. Taken once the
  // commit's other effects have run, a host's among them, which may look for the video in its own page.
  useEffect(() => {
    if (mode !== 'document' || !stage) return
    const taken = takeOverDocumentPictureInPicture()
    let current = true
    if (taken) queueMicrotask(() => { if (current) put(taken, stage) })
    return () => {
      current = false
      const pip = heldRef.current ?? taken
      heldRef.current = null
      if (pip && !pip.closed) handOverDocumentPictureInPicture(pip)
    }
  }, [mode, stage, put])

  const toggleDocument = useCallback(() => {
    const pip = heldRef.current
    if (pip) return pip.close()
    const view = stage?.ownerDocument.defaultView
    if (!stage || !view || opening.current) return
    opening.current = true
    const shown = videoRef.current
    const size = shown && shownSize(shown)
    const height = Math.round(WINDOW_WIDTH * ((size?.height || 9) / (size?.width || 16)))
    // nothing may be awaited before this: `requestWindow` needs the click's activation
    openDocumentPictureInPicture(view, { width: WINDOW_WIDTH, height })
      .then((opened) => {
        if (stage.isConnected) put(opened, stage)
        else opened.close()
      })
      .catch((error) => console.warn('picture in picture was refused', error))
      .finally(() => { opening.current = false })
  }, [stage, put])

  const toggle = useCallback(() => {
    void controller.current?.toggle().catch((error) => {
      console.warn('picture in picture was refused', error)
    })
  }, [])

  // null rather than a dead callback: the chrome hides the control instead of offering one that
  // cannot work, and there is nothing to composite without both a video and a subtitle layer.
  return {
    toggle: mode === 'document'
      ? video && stage ? toggleDocument : null
      : video && subtitles && mode ? toggle : null,
    mode,
    burnedIn,
    window: held?.window ?? null,
  }
}

const onVisibility = (changed: () => void) => {
  document.addEventListener('visibilitychange', changed)
  return () => document.removeEventListener('visibilitychange', changed)
}
/**
 * Whether the page is hidden behind a picture in picture window, for which it still composites its subtitles. Lines of the
 * page's own text go on then, and what a worker draws on a canvas does not.
 */
export const useBehindWindow = () =>
  useSyncExternalStore(onVisibility, () => document.hidden && !!document.pictureInPictureElement, () => false)
