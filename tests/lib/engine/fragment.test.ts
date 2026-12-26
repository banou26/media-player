import { describe, expect, it } from 'vite-plus/test'

import { addHole } from '../../../src/lib/engine/fragment'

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
