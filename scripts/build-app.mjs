import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'

import { build } from 'vite-plus'

rmSync('fkn.json', { force: true })

const { exports: entries } = JSON.parse(readFileSync('package.json', 'utf8'))
const libraryAssets = new Map([
  ['@banou/cadence/worker.js', './cadence-worker.js'],
  ['../decoder/cadence-video.wasm', './cadence-video.wasm'],
  ['./lib/audio/volume-normalizer-worklet.js', './volume-normalizer-worklet.js'],
  ['./lib/assets/noto-sans-jp.otf', './noto-sans-jp.otf'],
])

// Both builds use the same subtitle decoder and worker. Keep a single copy in the archive.
const shared = new Set(existsSync('dist/assets') ? readdirSync('dist/assets').map(file => 'assets/' + file) : [])

// public/ also holds test media and local files. Copy only the runtime files below.
await build({
  mode: 'package',
  base: '/app/',
  experimental: {
    renderBuiltUrl: file => shared.has(file) ? '/dist/' + file : undefined,
  },
  build: {
    outDir: 'app', emptyOutDir: true, copyPublicDir: false, chunkImportMap: false,
    rollupOptions: {
      // The widget is named in package.json, so it keeps its name. It shares the player's chunks with the app.
      input: { index: 'index.html', embed: 'src/embed.ts' },
      output: { entryFileNames: ({ name }) => name === 'embed' ? 'embed.js' : 'assets/[name]-[hash].js' },
    },
  },
  plugins: [{
    name: 'reuse-library-assets',
    enforce: 'pre',
    resolveId(id) {
      const entry = libraryAssets.get(id.replace(/\?no-inline&url$/, ''))
      if (entry && id.endsWith('?no-inline&url')) return '\0player-asset:' + entry
    },
    load(id) {
      if (id.startsWith('\0player-asset:')) {
        const path = entries[id.slice('\0player-asset:'.length)]
        return 'export default ' + JSON.stringify(path.slice(1))
      }
    },
  }],
})

for (const file of shared) {
  if (!existsSync('app/' + file)) continue
  if (!readFileSync('app/' + file).equals(readFileSync('dist/' + file))) throw new Error('Different copies of ' + file)
  rmSync('app/' + file)
}

const manifest = JSON.parse(readFileSync('public/player.webmanifest', 'utf8'))
for (const icon of manifest.icons) {
  icon.src = icon.src.replace(/^\//, '')
  copyFileSync('public/' + icon.src, 'app/' + icon.src)
}
writeFileSync('app/player.webmanifest', JSON.stringify(manifest, null, 2) + '\n')
copyFileSync('node_modules/@fontsource-variable/montserrat/LICENSE', 'app/montserrat-license.txt')
mkdirSync('app/anime4k')
copyFileSync('vendor/anime4k/LICENSE', 'app/anime4k/LICENSE')

// FKN supplies the document and imports main directly. Reuse Vite's actual entry and stylesheets.
const html = readFileSync('app/index.html', 'utf8')
const entry = html.match(/<script type="module"[^>]* src="(\/app\/assets\/[\w.-]+\.js)"/)?.[1]
const styles = [...html.matchAll(/<link rel="stylesheet"[^>]* href="(\/app\/assets\/[\w.-]+\.css)"/g)].map(match => match[1])
if (!entry || !styles.length) throw new Error('Missing FKN entry or stylesheet')
writeFileSync('app/index.js', `for (const href of ${JSON.stringify(styles)}) {
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = href
  document.head.append(link)
}
await import(${JSON.stringify(entry)})
`)
