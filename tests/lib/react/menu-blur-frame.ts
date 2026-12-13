import { createElement } from 'react'
import { createRoot } from 'react-dom/client'

import MediaPlayer from '../../../src/lib/react/video-player'
import { createFakeRemoteMedia } from './remote-media.fixture'

const media = createFakeRemoteMedia({ duration: 120 })
const container = document.getElementById('root')!

createRoot(container).render(
  createElement(MediaPlayer, {
    media,
    expose: { origin: location.origin },
  }),
)
