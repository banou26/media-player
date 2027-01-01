/// <reference types="node" />
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

const ROOT = join(import.meta.dirname, '..')
const { exports } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  exports: Record<string, string | { types: string, import: string }>
}
const libConfig = readFileSync(join(ROOT, 'vite.lib.config.ts'), 'utf8')

describe('the package exports', () => {
  it('packs the app and library without local media, private keys or browser test captures', () => {
    const dir = mkdtempSync(join(tmpdir(), 'media-player-pack-'))
    try {
      writeFileSync(join(dir, 'package.json'), readFileSync(join(ROOT, 'package.json')))
      const included = [
        'app/index.js', 'app/assets/player.js', 'app/assets/libav.wasm', 'app/player.webmanifest', 'store/cover.webp', 'fkn.json',
        'dist/index.js', 'dist/cadence/index.js', 'dist/cadence-worker.js', 'src/lib/react/components/video-layer.tsx',
        'src/lib/assets/noto-sans-jp.otf',
        'decoder/cadence-video.wasm', 'decoder/packets.c', 'decoder/avc.c', 'decoder/avc-bin.c', 'decoder/hevc.c', 'decoder/residual.c',
        'decoder/boundaries.c', 'decoder/paired.h', 'decoder/predict.awk', 'decoder/whole.h', 'decoder/macroblock.awk',
        'decoder/avc-edges.h', 'decoder/edges.awk', 'decoder/rows.h', 'decoder/rows.awk',
        'decoder/build.sh', 'decoder/templates.sh', 'decoder/COPYING.LGPLv2.1', 'decoder/LICENSE.md', 'decoder/README.md',
      ]
      const excluded = [
        'public/local.mkv', 'build/test-video.mp4', '.fkn/keys.json', '.fkn/release.key', 'release.key',
        'vendor/flyhigh/flyhighfg.bin', 'vendor/flyhigh/graph.json', 'src/lib/react/__screenshots__/play.test.tsx/one.png',
        'src/lib/engine/.vitest-attachments/a.json',
        'decoder/ffmpeg-9.1.tar.xz', 'decoder/decoder-source.zip', 'decoder/other.wasm',
      ]
      for (const file of [...included, ...excluded]) {
        mkdirSync(dirname(join(dir, file)), { recursive: true })
        writeFileSync(join(dir, file), '')
      }
      const report = execFileSync('npm', ['pack', '--dry-run', '--offline', '--ignore-scripts', '--json'], {
        cwd: dir, encoding: 'utf8', timeout: 10_000,
      })
      const [bundle] = Object.values(JSON.parse(report)) as { files: { path: string }[] }[]
      expect(bundle!.files.map((f) => f.path).sort()).toEqual(['package.json', ...included].sort())
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)

  it('names, for each subpath, a script the lib build writes and the declarations tsc emits beside it', () => {
    const scripts = Object.entries(exports).filter((entry): entry is [string, { types: string, import: string }] => typeof entry[1] === 'object')
    expect(scripts.map(([path]) => path)).toEqual(['.', './engine', './remote', './language', './chapters', './ambient', './embed', './embed/dom', './cadence'])
    for (const [path, { types, import: script }] of scripts) {
      const name = /^\.\/dist\/(.+)\.js$/.exec(script)?.[1]
      expect(name, path).toBeDefined()
      const entry = 'src/lib/' + name + (existsSync(join(ROOT, 'src/lib', name + '.tsx')) ? '.tsx' : '.ts')
      expect(libConfig, path).toMatch(new RegExp(`'?${name}'?: '${entry}'`))
      expect(types, path).toBe(`./dist/${name}.d.ts`)
    }
  })
})

/**
 * What a module loads when it runs, followed through its relative imports: `import type` and `export type` load
 * nothing. Without `later`, what it loads only through `import()` is left out.
 */
const loads = (file: string, seen = new Set<string>(), later = true): Set<string> => {
  const key = relative(ROOT, file)
  if (seen.has(key)) return seen
  seen.add(key)
  const source = readFileSync(file, 'utf8')
  const specifiers = [
    ...source.matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/gm),
    ...later ? source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]/g) : [],
  ].map(([, specifier]) => specifier!)
  for (const specifier of specifiers) {
    if (!specifier.startsWith('.')) { seen.add(specifier); continue }
    const path = join(dirname(file), specifier.replace(/\?.*$/, ''))
    // an asset (an svg, a worklet as a url) is loaded but carries no imports to follow
    if (/\.(?!tsx?$)\w+$/.test(path) && existsSync(path)) { seen.add(relative(ROOT, path)); continue }
    const base = path.replace(/\.js$/, '')
    const found = [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')].find(existsSync)
    expect(found, `${specifier} from ${key} resolves to no file`).toBeDefined()
    loads(found!, seen, later)
  }
  return seen
}

describe('the chapters subpath', () => {
  it('control: the walk sees the root entry load React, the engine and the remote', () => {
    const root = [...loads(join(ROOT, 'src/lib/index.tsx'))]
    expect(root).toContain('react')
    expect(root).toContain('src/lib/engine/index.ts')
    expect(root).toContain('src/lib/remote/index.ts')
  })

  it('loads the classifier and nothing else', () => {
    expect([...loads(join(ROOT, 'src/lib/chapters/index.ts'))]).toEqual(['src/lib/chapters/index.ts', 'src/lib/utils/chapters.ts'])
  })
})

describe('the ambient subpath', () => {
  it('has no dependency on the player, workers or a UI framework', () => {
    const modules = [...loads(join(ROOT, 'src/lib/ambient/index.ts'))]
    expect(modules).toContain('src/lib/ambient/sampler.ts')
    expect(modules.filter(path => !path.startsWith('src/lib/ambient/'))).toEqual([])
  })
})

describe('the embed subpath', () => {
  it('leaves the player itself to the frame it opens', () => {
    const modules = [...loads(join(ROOT, 'src/lib/embed/index.tsx'))]
    expect(modules).toContain('src/lib/remote/index.ts')
    expect(modules.filter(path => /@emotion\/react|react\/|engine\/index|libav|jassub|videojs|formatjs/.test(path))).toEqual([])
  })

  it('provides a framework-free DOM entry with no React or Emotion dependency', () => {
    const modules = [...loads(join(ROOT, 'src/lib/embed/dom.ts'))]
    expect(modules).toContain('src/lib/remote/index.ts')
    expect(modules.filter(path => /^react$|react\/|^@emotion\/|engine\/index|libav|jassub|videojs|formatjs/.test(path))).toEqual([])
  })
})

describe('lazy-loaded thin JS wrappers', () => {
  it('keeps libav-wasm, jassub, and ass-compiler out of static engine imports', () => {
    const entry = join(ROOT, 'src/lib/engine/index.ts')
    const all = [...loads(entry)]
    expect(all).toContain('libav-wasm')
    expect(all).toContain('jassub')
    const staticOnly = [...loads(entry, new Set(), false)]
    expect(staticOnly.filter((spec) => spec === 'libav-wasm' || spec === 'jassub' || spec === 'ass-compiler')).toEqual([])
  })

  it('keeps libav-wasm, jassub, ass-compiler, and @banou/cadence out of static root imports', () => {
    const entry = join(ROOT, 'src/lib/index.tsx')
    const all = [...loads(entry)]
    expect(all).toContain('libav-wasm')
    expect(all).toContain('jassub')
    const staticOnly = [...loads(entry, new Set(), false)]
    expect(staticOnly.filter((spec) => spec === 'libav-wasm' || spec === 'jassub' || spec === 'ass-compiler' || spec === '@banou/cadence')).toEqual([])
  })

  it('keeps @banou/cadence out of static cadence imports', () => {
    const entry = join(ROOT, 'src/lib/cadence/index.tsx')
    expect([...loads(entry)]).toContain('@banou/cadence')
    expect([...loads(entry, new Set(), false)]).not.toContain('@banou/cadence')
  })
})

describe('the labels', () => {
  it('reach FormatJS and the catalogues only through import(), so a player in English loads neither', () => {
    const entry = join(ROOT, 'src/lib/index.tsx')
    const all = [...loads(entry)]
    // control: the walk finds them at all
    expect(all).toContain('@formatjs/intl')
    expect(all).toContain('src/lib/locales/fr.json')
    expect([...loads(entry, new Set(), false)].filter((loaded) => loaded.startsWith('@formatjs') || loaded.includes('/locales/'))).toEqual([])
  })
})
