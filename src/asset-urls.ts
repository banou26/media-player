// The player's workers and wasm.
//
// libav still ships through `copy-assets` into the app's public directory. jassub does not, and
// cannot: from 2.0 its worker is an ES MODULE that imports `abslink` and `lfa-ponyfill` by bare
// specifier plus five relative siblings, so copying one file out of `node_modules` produces
// something no browser can load. The bundler has to build that graph, which is what `?worker&url`
// asks it to do.
//
// `?no-inline` on the other five is what keeps them files. Vite inlines every asset as a base64 data
// url when `build.lib` is set, ignoring `assetsInlineLimit`, and the two wasm builds, their two
// scripts and the fallback font come to about 4.5 MB, which would land in the entry chunk of any
// consumer that builds as a library. This repo builds as an app, where the limit applies and they
// would stay files anyway; the query is here because README points at this file as the pattern to
// copy, and the consumers that follow it do build as libraries.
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

// FKN serves the npm files at their package paths, so the app's root there is /app/.
export const publicPath = new URL(import.meta.env.BASE_URL, window.location.origin).href
export const libavWorkerUrl = new URL('libav-worker.js', publicPath).href

export {
  jassubWorkerUrl, jassubWasmUrl, jassubWasmWorkerUrl, jassubLegacyWasmUrl, jassubLegacyWasmWorkerUrl, defaultFontUrl,
  cjkFontUrl, normalizerWorkletUrl,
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
