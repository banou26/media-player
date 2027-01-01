import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { checkFile, contentTypeOf, contentsOf, fileDigestOf, judgeRelease, listingOf, listingImageTypeOf,
  LISTING_IMAGE_MAX_BYTES, verifyKeyList, verifyReleaseAlone } from '@fkn/package-manifest'

const signed = process.argv.includes('--signed')
const dir = mkdtempSync(join(tmpdir(), 'player-package-'))
const root = join(dir, 'package')
const bytes = path => readFileSync(join(root, path))
const json = path => JSON.parse(bytes(path).toString())

const check = async () => {
  const output = execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', dir, '--json'], { encoding: 'utf8' })
  const [report] = Object.values(JSON.parse(output))
  execFileSync('tar', ['-xzf', join(dir, report.filename), '-C', dir])
  const pkg = json('package.json')
  const paths = report.files.map(file => file.path)
  const list = verifyKeyList(JSON.parse(readFileSync('.fkn/keys.json', 'utf8')))
  assert.ok(!('ok' in list), list.message)
  assert.equal(pkg.name, '@banou/media-player')
  assert.equal(pkg.main, 'app/index.js')
  assert.equal(pkg.module, 'dist/index.js')
  assert.deepEqual(pkg.exports['.'], { types: './dist/index.d.ts', import: './dist/index.js' })
  assert.ok(pkg.keywords.includes('fkn') && pkg.keywords.includes('fkn-type:app'))
  assert.equal(pkg.fkn.app, list.app)
  assert.equal(pkg.fkn.signed, true)
  assert.equal(pkg.fkn.url, 'https://player.fkn.app/')
  assert.deepEqual(pkg.fkn.allow, ['microphone', 'speaker-selection'])

  // FKN drops a widget whose entry is missing without a word
  const { widgets } = pkg.fkn
  const required = [
    pkg.main, ...widgets.map(widget => widget.entry),
    ...json('app/player.webmanifest').icons.map(icon => 'app/' + icon.src),
    ...Object.values(pkg.exports).flatMap(entry => typeof entry === 'string' ? entry : Object.values(entry))
      .map(path => path.replace(/^\.\//, '')),
  ]
  for (const path of required) assert.ok(paths.includes(path), 'Missing ' + path)
  const cadenceWorker = readFileSync(new URL(import.meta.resolve('@banou/cadence/worker.js')))
  assert.ok(bytes('dist/cadence-worker.js').equals(cadenceWorker), 'Packaged Cadence worker differs from the installed version')
  for (const path of pkg.files.filter(path => path.startsWith('decoder/'))) {
    assert.ok(bytes(path).equals(readFileSync(path)), 'Mismatched decoder file: ' + path)
  }
  // Older decoders expose receive too, but can only return packed pictures.
  const decoder = new WebAssembly.Module(bytes('decoder/cadence-video.wasm'))
  const wasi = Object.fromEntries(WebAssembly.Module.imports(decoder).map(({ name }) => [name, () => { throw new Error(name) }]))
  const { receive, picture, plane } = new WebAssembly.Instance(decoder, { wasi_snapshot_preview1: wasi }).exports
  assert.equal(receive.length, 2, 'Cadence decoder must accept the first picture index and the separate-plane flag')
  assert.equal(typeof picture, 'function', 'Missing packed Cadence picture')
  assert.equal(typeof plane, 'function', 'Missing Cadence plane reader')
  const licences = bytes('app/licenses/all.txt').toString()
  for (const name of ['libav-wasm', 'jassub', 'lfa-ponyfill', 'FFmpeg 9.1 (Cadence)', 'Noto Sans JP', 'Liberation Sans', 'Anime4K']) {
    assert.ok(licences.includes(name), 'No licence for ' + name)
  }
  assert.ok(licences.includes(bytes('decoder/README.md').toString().trim()), 'Missing decoder source links')
  assert.ok(!licences.includes('rvfc-polyfill'))
  assert.ok(!paths.some(file => /\.(?:bin|xz)$|\/flyhighfg[^/]*\.json$/.test(file)), 'Unexpected model or source archive')
  const renderer = paths.filter(path => /\/jassub-worker(?:-modern)?-[\w-]{8}\.wasm$/.test(path))
  assert.equal(renderer.length, 2, 'Ship exactly one pair of subtitle decoders')
  for (const file of paths.filter(path => path.endsWith('.js'))) {
    assert.ok(!bytes(file).includes('_rvfcpolyfillmap'), 'Global frame shim in ' + file)
  }
  // Chrome reads the second, so the test below would not miss the first, which Safari reads.
  for (const name of ['libav', 'libav-jspi']) {
    assert.ok(paths.some(path => new RegExp(`^app/assets/${name}-[\\w-]{8}\\.wasm$`).test(path)), 'Missing ' + name)
  }
  for (const path of paths) {
    assert.doesNotMatch(path, /(^|\/)(?:\.fkn|\.vitest-attachments|__screenshots__|public|tests|zzharness)\/|\.(?:key|mkv|mp[34]|webm|wav|mov|tar\.xz)$/i)
  }

  // The library's own entry draws the whole app as soon as it runs, so no widget may load it.
  const [app] = /\/app\/assets\/[\w.-]+\.js/.exec(bytes(pkg.main).toString())
  const loaded = path => [...bytes(path).toString().matchAll(/\bfrom\s*["'](\.[^"']+)["']|\bimport\s*\(?\s*["'](\.[^"']+)["']/g)]
    .map(match => join(path, '..', match[1] ?? match[2]))
  for (const { entry } of widgets) {
    const seen = new Set([entry])
    for (const path of seen) for (const next of loaded(path)) seen.add(next)
    assert.ok(seen.size > 3 && !seen.has(app.slice(1)), entry + ' loads ' + [...seen])
  }

  const hashes = paths.filter(path => path !== 'fkn.json').map(path => ({
    path, digest: fileDigestOf(bytes(path)), type: contentTypeOf(path),
  }))
  const contents = contentsOf(pkg.name, pkg.version, hashes)
  assert.ok(!('ok' in contents), contents.message)
  const listing = listingOf(pkg.fkn, contents)
  assert.deepEqual(listing.problems, [])
  assert.ok(listing.screenshots.length >= 1)
  for (const path of [listing.cover, listing.background, ...listing.screenshots]) {
    const data = bytes(path)
    assert.ok(data.length <= LISTING_IMAGE_MAX_BYTES && listingImageTypeOf(path, data), path)
  }

  if (signed) {
    const release = verifyReleaseAlone(bytes('fkn.json').toString(), { now: Math.floor(Date.now() / 1000) })
    assert.ok(release.ok, release.message)
    assert.equal(release.app, list.app)
    const verdict = judgeRelease(release, list)
    assert.ok(verdict.ok, verdict.message)
    assert.equal(release.contents.name, pkg.name)
    assert.equal(release.version, pkg.version)
    assert.equal(release.url, pkg.fkn.url)
    assert.ok(release.perSource.includes('npm:' + pkg.name))
    assert.deepEqual(Object.keys(release.contents.files).sort(), hashes.map(entry => entry.path).sort())
    for (const { path, digest } of hashes) assert.equal(checkFile(release.contents, path, digest), 'ok', path)
  } else {
    assert.ok(!existsSync(join(root, 'fkn.json')), 'Rebuild the package before checking unsigned output')
  }

  // Resolve the bare imports from a consumer next to the extracted tarball, with the checkout's installed peers.
  const consumer = join(dir, 'consumer')
  mkdirSync(join(consumer, 'node_modules', '@banou'), { recursive: true })
  symlinkSync(root, join(consumer, 'node_modules', pkg.name), 'dir')
  symlinkSync(resolve('node_modules'), join(dir, 'node_modules'), 'dir')
  writeFileSync(join(consumer, 'smoke.mjs'), `
    import assert from 'node:assert/strict'
    import Player, { MediaPlayer, inputToRemuxerInput } from '@banou/media-player'
    import { startPlayback } from '@banou/media-player/engine'
    import { mediaPlayer } from '@banou/media-player/remote'
    import { languageOf } from '@banou/media-player/language'
    import { classifyChapters } from '@banou/media-player/chapters'
    import { createAmbientRenderer } from '@banou/media-player/ambient'
    import { useCadence } from '@banou/media-player/cadence'
    import { EmbeddedPlayer, mountEmbeddedPlayer, prepareEmbeddedPlayer, PLAYER_PACKAGE, PLAYER_WIDGET, PLAYER_PROTOCOL } from '@banou/media-player/embed'
    import { mountEmbeddedPlayer as mountDom, prepareEmbeddedPlayer as prepareDom, PLAYER_PACKAGE as domPkg, PLAYER_WIDGET as domWidget, PLAYER_PROTOCOL as domProtocol } from '@banou/media-player/embed/dom'
    assert.equal(Player, MediaPlayer)
    assert.equal(mountEmbeddedPlayer, mountDom)
    assert.equal(prepareEmbeddedPlayer, prepareDom)
    assert.equal(PLAYER_PACKAGE, domPkg)
    assert.equal(PLAYER_WIDGET, domWidget)
    assert.equal(PLAYER_PROTOCOL, domProtocol)
    for (const value of [Player, startPlayback, mediaPlayer, languageOf, classifyChapters, createAmbientRenderer, useCadence, EmbeddedPlayer, mountEmbeddedPlayer, prepareEmbeddedPlayer]) {
      assert.equal(typeof value, 'function')
    }
    const input = await inputToRemuxerInput({ blob: new Blob(['media']) })
    assert.equal(new TextDecoder().decode(await input.read(1, 3)), 'edi')
  `)
  execFileSync(process.execPath, ['smoke.mjs'], { cwd: consumer, stdio: 'inherit', timeout: 20_000 })

  if (process.argv.includes('--browser')) {
    const { playPackage, playWidget } = await import('../tests/fkn-package.mjs')
    await playPackage(root, pkg.main, contents)
    for (const widget of widgets) await playWidget(root, widget, contents)
  }
  console.log(pkg.name, pkg.version, signed ? 'signed' : 'unsigned', paths.length, 'files,', report.size, 'bytes packed')
}

try {
  await check()
} finally {
  rmSync(dir, { recursive: true, force: true })
}
