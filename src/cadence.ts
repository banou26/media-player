import { useCadence } from './lib/cadence'
import { settings, useSettings } from './settings'
import workerUrl from '@banou/cadence/worker.js?no-inline&url'
import decoderUrl from '../decoder/cadence-video.wasm?no-inline&url'

const assets = { workerUrl, decoderUrl }

/** A title explicitly marked as non-anime keeps its original frames in the standalone app and widget. */
export const usePlayerCadence = (anime?: boolean) => {
  const layer = useCadence(assets, undefined, { settings: useSettings(), onSettingsChange: settings.change })
  const enabled = anime ?? new URLSearchParams(window.location.search).get('anime') !== '0'
  return enabled ? layer : undefined
}
