import { createElement } from 'react'
import { createRoot } from 'react-dom/client'

import MediaPlayer from '../../../src/lib/react/video-player'

createRoot(document.body).render(createElement(MediaPlayer, { media: document.createElement('video') }))
