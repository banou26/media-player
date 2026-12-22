import { useCadence } from './lib/cadence'
import { settings, useSettings } from './settings'
import workerUrl from '@banou/cadence/worker.js?no-inline&url'
import decoderUrl from '../decoder/cadence-video.wasm?no-inline&url'
import wasmUrl from '../vendor/flyhigh/flyhigh_web_bg.wasm?no-inline&url'
import weightsUrl from '../vendor/flyhigh/flyhighfg.bin?no-inline&url'
import manifestUrl from '../vendor/flyhigh/flyhighfg.json?no-inline&url'
import graphUrl from '../vendor/flyhigh/graph.json?no-inline&url'

const assets = { workerUrl, decoderUrl, flyHigh: { wasmUrl, weightsUrl, manifestUrl, graphUrl } }

/** A link can suggest the same profile as an embedded title. Missing or invalid hints use the local default. */
export const usePlayerCadence = (anime?: boolean) => {
  const hint = new URLSearchParams(window.location.search).get('anime')
  return useCadence(assets, anime ?? (hint === '1' ? true : hint === '0' ? false : undefined), {
    settings: useSettings(), onSettingsChange: settings.change,
  })
}
