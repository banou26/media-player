import type { VideoLayer } from '@banou/media-player'
import { attachCadence } from '@banou/cadence'
import workerUrl from '@banou/cadence/worker.js?no-inline&url'
import decoderUrl from '../decoder/cadence-video.wasm?no-inline&url'

const mount: VideoLayer = (surface) => attachCadence({ ...surface, workerUrl, decoderUrl })

export const cadence = {
  label: 'Cadence',
  preference: 'media-player.cadence',
  available: typeof navigator !== 'undefined' && !!navigator.gpu && typeof OffscreenCanvas !== 'undefined',
  mount,
}
