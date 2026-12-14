import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

import { build } from 'vite-plus'
import { createAmbientRenderer } from '@banou/media-player/ambient'

// Importing the public entry must work without a browser, a player or a video.
assert.equal(createAmbientRenderer().computeAmbientGlowVars('around', 100, 'edge').left, '-6.40rem')

const bundle = async (source) => {
  const entry = fileURLToPath(import.meta.url)
  const [result] = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    plugins: [{ name: 'ambient-consumer', load: id => id === entry ? source : null }],
    build: { write: false, target: 'esnext', lib: { entry, formats: ['es'] } },
  })
  const [chunk] = result.output
  assert.equal(result.output.length, 1)
  assert.deepEqual(chunk.imports, [])
  assert.deepEqual(chunk.dynamicImports, [])
  return chunk.code
}

const control = 'export const value = 1'
const used = await bundle("export { createAmbientRenderer } from '@banou/media-player/ambient'")
assert.match(used, /createAmbientRenderer/)
assert.match(used, /requestVideoFrameCallback/)
const image = await bundle("export { drawAmbientImage } from '@banou/media-player/ambient'")
assert.match(image, /drawAmbientImage/)
assert.doesNotMatch(image, /getImageData|requestVideoFrameCallback|requestAnimationFrame/, 'images need no readback or frame loop')
const unused = await bundle(`import '@banou/media-player/ambient'\n${control}`)
assert.equal(unused, await bundle(control), 'the unused ambient entry must disappear from a production bundle')
