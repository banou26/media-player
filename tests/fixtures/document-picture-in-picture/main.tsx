import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import createCache from '@emotion/cache'
import { CacheProvider } from '@emotion/react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'

/**
 * A top level page for tests/document-picture-in-picture.test.ts: `requestWindow` refuses a frame, and Vitest runs
 * every browser test in one.
 */

const httpSource = async (file: string) => {
  const head = await fetch(file, { method: 'HEAD' })
  const size = Number(head.headers.get('content-length'))
  if (!head.ok || !size) throw new Error(`${file} is missing; npm run fixtures makes it`)
  return {
    size,
    read: async (offset: number, length: number) => {
      const end = Math.min(offset + length, size) - 1
      if (end < offset) return new ArrayBuffer(0)
      return (await fetch(file, { headers: { range: `bytes=${offset}-${end}` } })).arrayBuffer()
    },
  }
}

// Speedy, as Emotion is in a production build: its rules then reach the page through `insertRule`, which leaves no
// text in any style element for a copy to read.
const cache = createCache({ key: 'css', speedy: true })

const query = new URLSearchParams(window.location.search)
const episodes = await Promise.all([httpSource(query.get('file') ?? '/frame-step.mkv'), httpSource('/test-video.mkv')])

const App = () => {
  const [episode, setEpisode] = useState(0)
  Object.assign(window, { nextEpisode: () => setEpisode(1), emotionSheet: cache.sheet })
  // as ripple keeps its volume: the host looks for the player's video in its own effect
  useEffect(() => {
    Object.assign(window, { videoOnMount: !!document.querySelector('#player video') })
  }, [episode])
  const ambientMode = query.has('ambient') ? true : undefined
  return (
    <CacheProvider value={cache}>
      <MediaPlayer key={episode} {...episodes[episode]!} {...playerAssets} preferredSubtitleLanguage='eng' ambientMode={ambientMode} autoplay />
    </CacheProvider>
  )
}

// StrictMode runs every effect twice in development, as a host's development build does
createRoot(document.getElementById('player')!).render(<StrictMode><App /></StrictMode>)
