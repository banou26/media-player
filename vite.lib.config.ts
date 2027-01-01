import { posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, lazyPlugins } from 'vite-plus'
import react from '@vitejs/plugin-react'

import { dependencies, peerDependencies, devDependencies } from './package.json'

// peerDependencies is load-bearing here, not decoration: react and @emotion/react are peers precisely so
// the host supplies them, and a peer that fell out of this list would be BUNDLED, which is the exact
// duplicate-React failure the peer range exists to prevent.
const externals = [
  // Hosts import our copy of JASSUB without its global video callback shim.
  ...Object.keys(dependencies ?? {}).filter(name => name !== 'jassub'),
  ...Object.keys(peerDependencies ?? {}),
  // Cadence's browser client must match the bundled worker.
  ...Object.keys(devDependencies ?? {}).filter((name) => name !== '@banou/cadence'),
]

// Subpath imports (libav-wasm/build/worker, @videojs/core/dom, react/jsx-runtime) belong to the same
// package and must stay external too, which an exact-string list would not catch.
const isExternal = (id: string) => externals.some((name) => id === name || id.startsWith(`${name}/`))

// The published library, built from src/lib. The app at src/ is built by vite.config.ts.
export default defineConfig({
  fmt: { semi: false, singleQuote: true },
  // public/ holds test media, which vite copies into whatever outDir it is building.
  publicDir: false,
  // Keep the hint on the emitted URLs too. A host may itself build a library.
  experimental: {
    renderBuiltUrl(file, { hostId, hostType }) {
      if (hostType !== 'js') return
      const path = posix.relative(posix.dirname(hostId), file) + '?no-inline'
      return { runtime: `new URL(${JSON.stringify('./' + path)}, import.meta.url).href` }
    },
  },
  resolve: { alias: { 'rvfc-polyfill': fileURLToPath(new URL('./scripts/empty.mjs', import.meta.url)) } },
  build: {
    target: 'esnext',
    outDir: 'dist',
    lib: {
      name: 'banou-media-player',
      entry: {
        index: 'src/lib/index.tsx',
        'engine/index': 'src/lib/engine/index.ts',
        'remote/index': 'src/lib/remote/index.ts',
        'language/index': 'src/lib/language/index.ts',
        'chapters/index': 'src/lib/chapters/index.ts',
        'cadence/index': 'src/lib/cadence/index.tsx',
        'ambient/index': 'src/lib/ambient/index.ts',
        'embed/index': 'src/lib/embed/index.tsx',
        'embed/dom': 'src/lib/embed/dom.ts',
      },
      fileName: (_format, name) => `${name}.js`,
      formats: ['es'],
    },
    rollupOptions: {
      external: isExternal,
      output: { assetFileNames: 'assets/[name]-[hash][extname]' },
    },
  },
  plugins: lazyPlugins(() => [
    {
      name: 'separate-subtitle-assets',
      enforce: 'pre',
      transform(code, id) {
        if (!id.endsWith('/jassub/dist/jassub.js')) return
        // The host supplies these three URLs. A second worker would also collide with the host's own worker manifest.
        // Keep the optional legacy decoder and font as files in both library builds.
        return code.replace(/new URL\('([.][^']+)', import[.]meta[.]url\)(?:[.]href)?/g, (_, file: string) => {
          if (file === './worker/worker.js' || file.startsWith('./wasm/jassub-worker-modern.')) {
            return `(() => { throw new Error('Missing JASSUB asset URL for ${file}') })()`
          }
          return `new URL('${file}?no-inline', import.meta.url).href`
        })
      },
    },
    react({
      jsxImportSource: '@emotion/react',
    }),
  ]),
})
