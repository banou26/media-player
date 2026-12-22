import type { Playing } from './use-playback'

import { useEffect, useRef, useState } from 'react'

const PAUSE_MS = 10 * 60_000

const mainScript = (page: Document) => page.querySelector('script[type="module"][src]')?.getAttribute('src')

const isOutdated = async () => {
  // FKN keeps the files of the packaged app with its page
  if (import.meta.env.MODE === 'package') return false
  const response = await fetch(import.meta.env.BASE_URL, { cache: 'no-store' })
  const latest = mainScript(new DOMParser().parseFromString(await response.text(), 'text/html'))
  return !!latest && latest !== mainScript(document)
}

/**
 * Whether the site has a newer version than this page, whose late files are gone then. It asks when a person starts
 * something, comes back to the tab, or misses such a file.
 */
export const useOutdated = (playing?: Playing) => {
  const [outdated, setOutdated] = useState(false)
  const again = useRef(Date.now() + PAUSE_MS)
  const ask = () => {
    again.current = Date.now() + PAUSE_MS
    void isOutdated().then(setOutdated, () => {})
  }
  const askAgain = () => { if (Date.now() >= again.current) ask() }
  useEffect(() => { if (playing?.gesture) askAgain() }, [playing?.sequence])
  useEffect(() => {
    const listening = new AbortController()
    const { signal } = listening
    document.addEventListener('visibilitychange', () => { if (!document.hidden) askAgain() }, { signal })
    // once, since a library of songs misses its one file with every song
    window.addEventListener('vite:preloadError', ask, { signal, once: true })
    return () => listening.abort()
  }, [])
  const ignore = () => {
    again.current = Infinity
    setOutdated(false)
  }
  return { outdated, ignore }
}
