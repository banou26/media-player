/// <reference types="node" />
import type { Plugin } from 'vite-plus'

import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'vite-plus'

const text = (...parts: string[]) => readFileSync(join(...parts), 'utf8').trim()
const notice = (name: string) => text('scripts/licences', name + '.txt')
const ofl = () => text('src/lib/assets/noto-sans-jp.LICENSE.txt')
const fileName = 'licenses/all.txt'
const separator = '\n\n' + '='.repeat(80) + '\n\n'

// The published packages of these two helpers specify MIT and the author, but omit the licence text.
const mit = () => 'Copyright (c) ThaUnknown\n\n' + notice('mit')

const entry = (root: string) => {
  const { name, version, license, repository } = JSON.parse(text(root, 'package.json'))
  const url = (repository?.url ?? repository)?.replace(/^git\+|\.git$/g, '')
  const files = readdirSync(root).filter(file => /^(?:licen[cs]es?|copying|notice|copyright)\b/i.test(file)).sort()
  const details: string[] = files.map(file => text(root, file))
  if (name === 'rvfc-polyfill' || /^A?GPL-/.test(license)) throw new Error('Unexpected licence for ' + name)
  if (name === 'libav-wasm') {
    details.push('Includes FFmpeg 7.1, LGPL-2.1-or-later. Source, patches and build instructions\n' +
      'https://github.com/banou26/libav-wasm/tree/v' + version + '\nhttps://ffmpeg.org/releases/ffmpeg-7.1.tar.xz')
  }
  if (name === 'jassub') {
    details.push('The player omits the global video frame callback shim. The subtitle renderer uses libass, FreeType, HarfBuzz, FriBidi and Brotli.\n' +
      'Source and build instructions\nhttps://github.com/ThaUnknown/jassub/tree/fe37d397b19d328d549844f892f40aed3e5a4a9e\n\n' + notice('jassub'))
  }
  if (!files.length && license === 'MIT' && ['throughput', 'lfa-ponyfill'].includes(name)) details.push(mit())
  if (!details.length && license === 'Apache-2.0') details.push('See Apache License 2.0 in this list.')
  if (!details.length && name !== '@banou/cadence') throw new Error('Missing licence for ' + name)
  const title = name + ' ' + version
  return [title, [license, url].filter(Boolean).join('\n'), ...details].filter(Boolean).join('\n\n')
}

const licences = (roots: Set<string>) => {
  const entries = new Set([...roots].map(entry))
  for (const [name, body] of [
    ['Anime4K', text('vendor/anime4k/LICENSE')],
    ['Apache License 2.0', text('src/lib/flyhigh/vendor/LICENSE')],
    ['Brotli', notice('brotli')],
    ['FFmpeg 7.1.3 (Cadence)', text('decoder/README.md') + '\n\n' + text('decoder/LICENSE.md')],
    ['FlyHigh Engine 0.22.0 (web bindings)', text('src/lib/flyhigh/vendor/NOTICE')],
    ['FreeType', notice('freetype')],
    ['FriBidi', 'GNU LGPL 2.1 or later.\nhttps://github.com/fribidi/fribidi/tree/68162babff4f39c4e2dc164a5e825af93bda9983'],
    ['GNU Lesser General Public License 2.1', text('decoder/COPYING.LGPLv2.1')],
    ['HarfBuzz', notice('harfbuzz')],
    ['libass', notice('libass')],
    ['Liberation Sans 2.00.5 (default.woff2)', 'Digitized data copyright (c) 2010 Google Corporation.\nCopyright (c) 2012 Red Hat, Inc.\n\n' + ofl()],
    ['Noto Sans JP (noto-sans-jp.otf)', '© 2014-2021 Adobe (http://www.adobe.com/).\n\n' + ofl()],
  ]) entries.add(name + '\n\n' + body)
  return [...entries].sort((a, b) => a.localeCompare(b, 'en')).join(separator) + '\n'
}

/** Workers have their own module graphs. Vite's built-in licence list omits those and copied assets. */
export const collectLicences = () => {
  const roots = new Set<string>()
  const collect = (main = false): Plugin => ({
    name: 'player-licences',
    apply: 'build',
    generateBundle(_, bundle) {
      for (const chunk of Object.values(bundle)) {
        for (const id of chunk.type === 'chunk' ? chunk.moduleIds : chunk.originalFileNames) {
          const root = /^\0?(.*node_modules\/(?:@[^/]+\/)?[^/?]+)/.exec(id)?.[1]
          if (root) roots.add(resolve(root))
        }
      }
      if (main) this.emitFile({ type: 'asset', fileName, source: licences(roots) })
    },
  })
  // The development server has no output directory. Make the list only on its first request.
  const fromBuild = async () => {
    const result = await build({ logLevel: 'silent', build: { write: false, minify: false, copyPublicDir: false } })
    for (const output of Array.isArray(result) ? result : [result]) {
      if (!('output' in output)) continue
      const asset = output.output.find(item => item.fileName === fileName)
      if (asset?.type === 'asset') return asset.source
    }
    throw new Error('Missing ' + fileName)
  }
  const dev: Plugin = {
    name: 'player-licences-dev',
    apply: 'serve',
    configureServer(server) {
      let list: ReturnType<typeof fromBuild> | undefined
      server.middlewares.use('/' + fileName, async (_, response, next) => {
        try {
          const body = await (list ??= fromBuild())
          response.setHeader('Content-Type', 'text/plain; charset=utf-8')
          response.end(body)
        } catch (error) {
          list = undefined
          next(error)
        }
      })
    },
  }
  return { main: collect(true), dev, worker: () => [collect()] }
}
