import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'vite-plus'

// A host builds the published engine with its own config. It does not inherit the site's aliases.
const entry = fileURLToPath(import.meta.url)
const [result] = await build({
  configFile: false,
  publicDir: false,
  logLevel: 'silent',
  plugins: [{ name: 'engine-consumer', load: id => id === entry ? "export { startPlayback } from '@banou/media-player/engine'" : null }],
  build: { write: false, target: 'esnext', lib: { entry, formats: ['es'] } },
})
const chunks = result.output.filter(file => file.type === 'chunk')
assert.ok(chunks.some(chunk => chunk.exports.includes('startPlayback')))
assert.ok(chunks.some(chunk => chunk.code.includes('jassub-worker')), 'the test engine must include subtitle rendering')
for (const chunk of chunks) {
  assert.ok(!chunk.moduleIds.some(id => id.includes('/rvfc-polyfill/')), 'a host picked up rvfc-polyfill')
  assert.ok(!chunk.code.includes('_rvfcpolyfillmap'), 'the engine includes rvfc-polyfill')
  assert.ok(!chunk.code.includes('data:application/wasm'), 'the library embedded a decoder in JavaScript')
}

// A host supplies the worker and modern decoder. Its service worker can reserve worker-*.js for its own engine.
const assets = result.output.filter(file => file.type === 'asset').map(file => file.fileName)
assert.deepEqual(assets.filter(file => /(?:^|\/)worker-|jassub-worker-modern/.test(file)), [])
assert.ok(assets.some(file => /jassub-worker-.*\.wasm$/.test(file)), 'missing optional legacy decoder')
