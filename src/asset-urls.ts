// The player's workers and wasm.
//
// The bundler names each of them after its content, so a page that stays open while the site gets a new version keeps
// what it has loaded, and asks for nothing that belongs to another version.
//
// jassub's worker is an ES MODULE that imports `abslink` and `lfa-ponyfill` by bare specifier plus five relative
// siblings, so the bundler has to build that graph, which is what `?worker&url` asks it to do.
//
// `?no-inline` on the others is what keeps them files. Vite inlines every asset as a base64 data
// url when `build.lib` is set, ignoring `assetsInlineLimit`, and libav's wasm, jassub's, its two
// scripts and the fallback font would land in the entry chunk of any consumer that builds as a
// library. This repo builds as an app, where the limit applies and they would stay files anyway; the
// query is here because README points at this file as the pattern to copy, and the consumers that
// follow it do build as libraries.
import libavWorkerUrl from 'libav-wasm/build/worker.js?no-inline&url'
import libavWasmUrl from 'libav-wasm/build/libav.wasm?no-inline&url'
import libavJspiWasmUrl from 'libav-wasm/build/libav-jspi.wasm?no-inline&url'
import jassubWorkerUrl from 'jassub/dist/worker/worker.js?worker&url'
import jassubWasmUrl from 'jassub/dist/wasm/jassub-worker-modern.wasm?no-inline&url'
import jassubWasmWorkerUrl from 'jassub/dist/wasm/jassub-worker-modern.js?no-inline&url'
import jassubLegacyWasmUrl from 'jassub/dist/wasm/jassub-worker.wasm?no-inline&url'
import jassubLegacyWasmWorkerUrl from 'jassub/dist/wasm/jassub-worker.js?no-inline&url'
import defaultFontUrl from 'jassub/dist/default.woff2?no-inline&url'
import cjkFontUrl from './lib/assets/noto-sans-jp.otf?no-inline&url'
// a consumer imports `@banou/media-player/volume-normalizer-worklet.js?no-inline&url`; the app resolves the
// package name to its source, so it names the file directly
import normalizerWorkletUrl from './lib/audio/volume-normalizer-worklet.js?no-inline&url'

/**
 * Whether our decoder runs here, and the browser takes what it makes. Safari's Lockdown Mode is not the only setting that takes WebAssembly away, an
 * iPhone before iOS 17.1 has no MediaSource, and what talks to the decoder's worker needs `Promise.withResolvers` (Safari 17.4, Chrome 119, Firefox 121).
 */
export const hasDecoder = 'WebAssembly' in globalThis && 'withResolvers' in Promise && ('MediaSource' in globalThis || 'ManagedMediaSource' in globalThis)

// libav-wasm picks one of its two builds by the same check and appends that file's name to `publicPath`, where the
// fragment takes it.
const decoderUrl = 'Suspending' in (globalThis.WebAssembly ?? {}) ? libavJspiWasmUrl : libavWasmUrl
const publicPath = decoderUrl + '#'

export class DecoderLoadError extends Error {}

// FKN delivers signed package files to the page. Let it read the selected decoder once for
// playback, thumbnails and audio analysis. A worker fetching the package path can get a 404.
// All its workers read the same Blob, which the browser releases when the document is discarded.
let packagedPath: Promise<string> | undefined
const loadDecoder = async () => {
  const response = await fetch(decoderUrl, { signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error('HTTP ' + response.status)
  return URL.createObjectURL(await response.blob()) + '#'
}

export const libavPath = () => {
  if (import.meta.env.MODE !== 'package') return Promise.resolve(publicPath)
  return packagedPath ??= loadDecoder().catch(cause => {
    packagedPath = undefined
    throw new DecoderLoadError('Could not load the video decoder. Try again.', { cause })
  })
}

let warmed = false
/** Fetch the decoder while a person is still choosing a file. It is most of the wait before a first picture. */
export const warmDecoder = () => {
  if (warmed || !hasDecoder) return
  warmed = true
  if (import.meta.env.MODE === 'package') void libavPath().catch(() => {})
  // Read to the end, or the browser may drop the response instead of keeping it for the worker.
  else for (const url of [libavWorkerUrl, decoderUrl]) void fetch(url).then(response => response.blob()).catch(() => {})
}

export {
  libavWorkerUrl, jassubWorkerUrl, jassubWasmUrl, jassubWasmWorkerUrl, jassubLegacyWasmUrl, jassubLegacyWasmWorkerUrl,
  defaultFontUrl, cjkFontUrl, normalizerWorkletUrl,
}

export const playerAssets = {
  publicPath,
  libavWorkerUrl,
  jassubWorkerUrl,
  jassubWasmUrl,
  jassubWasmWorkerUrl,
  jassubLegacyWasmUrl,
  jassubLegacyWasmWorkerUrl,
  defaultFontUrl,
  cjkFontUrl,
  normalizerWorkletUrl,
}
