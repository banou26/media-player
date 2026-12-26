import { describe, expect, it } from 'vite-plus/test'

import { addHole, groupOf } from '../../../src/lib/engine/fragment'

describe('gaps between playable fragments', () => {
  it('keeps the far edge when a second read finds only part of the gap', () => {
    const gaps = new Map<number, number>()
    addHole(gaps, 17.267, 19.269)
    addHole(gaps, 17.267, 18.268)
    expect([...gaps]).toEqual([[19.269, 17.267]])
  })

  it('joins the gaps on both sides of a missing piece and keeps separate footage', () => {
    const gaps = new Map<number, number>()
    addHole(gaps, 4, 6)
    addHole(gaps, 9, 12)
    addHole(gaps, 12.5, 13)
    addHole(gaps, 6.01, 8.99)
    expect(gaps).toEqual(new Map([[12, 4], [13, 12.5]]))
  })
})

// The fragment header carries the default sample flags. A run can override them.
const run = (defaults: number, flags = 0, ...samples: number[]) => {
  const words = [
    28, 0x74666864, 0x20038, 1, 3750, 64, defaults, // tfhd
    20, 0x74666474, 0x1000000, 0, 0, // tfdt
    16 + samples.length * 4, 0x7472756e, flags, 2, ...samples, // trun
  ]
  const view = new DataView(new ArrayBuffer(words.length * 4))
  words.forEach((word, i) => view.setUint32(i * 4, word))
  return view.buffer
}

it('only discards a continuation when the fragment rules out a keyframe', () => {
  const dependent = 0x1010000
  const independent = 0x2000000
  expect(groupOf(run(dependent))).toBe('continuation')
  expect(groupOf(run(dependent, 4, independent))).toBe('closed')
  expect(groupOf(run(dependent, 0x400, dependent, independent))).not.toBe('continuation')
  expect(groupOf(run(independent))).not.toBe('continuation')
  expect(groupOf(run(0))).not.toBe('continuation')
})
