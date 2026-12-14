import assert from 'node:assert/strict'
import { test } from 'vite-plus/test'

import { drawAmbientImage } from '../../../src/lib/ambient'

const source = (naturalWidth: number, naturalHeight: number, complete = true) =>
  ({ naturalWidth, naturalHeight, complete } as HTMLImageElement)

test('draws directly from the loaded element once, preserving the aspect of tall and wide images', () => {
  for (const [width, height, w, h] of [
    [800, 1280, 160, 256],
    [800, 16000, 51, 1024],
    [16000, 1, 160, 1],
    [1, 16000, 1, 1024],
    [11, 13, 11, 13],
  ] as const) {
    const image = source(width, height)
    const draws: unknown[][] = []
    const ctx = { drawImage: (...args: unknown[]) => { draws.push(args) } }
    const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement
    assert.equal(drawAmbientImage(image, canvas), true)
    assert.deepEqual([canvas.width, canvas.height], [w, h])
    assert.equal(draws[0]![0], image)
    assert.deepEqual(draws, [[image, 0, 0, w, h]])
  }
})

test('waits for a complete image and requires positive whole-pixel limits', () => {
  let contexts = 0
  const canvas = { getContext: () => { contexts++; return null } } as unknown as HTMLCanvasElement
  for (const image of [source(100, 20, false), source(0, 20), source(40, 0)]) {
    assert.equal(drawAmbientImage(image, canvas), false)
  }
  for (const limit of [0, -1, NaN, Infinity, 0.5]) {
    assert.equal(drawAmbientImage(source(40, 20), canvas, { maxWidth: limit }), false)
    assert.equal(drawAmbientImage(source(40, 20), canvas, { maxHeight: limit }), false)
  }
  assert.equal(contexts, 0)
})

test('a missing context, lost surface or discarded image leaves the main image usable', () => {
  const image = source(40, 20)
  for (const getContext of [
    () => null,
    () => ({ isContextLost: () => true }),
    () => { throw new Error('transferred') },
    () => ({ drawImage: () => { throw new Error('discarded') } }),
  ]) {
    assert.equal(drawAmbientImage(image, { getContext } as unknown as HTMLCanvasElement), false)
  }
})
