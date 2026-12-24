import { expect, it } from 'vite-plus/test'

import { timeAtByte } from '../../../src/lib/utils/loaded'

const at = (indexes: [pos: number, timestamp: number][]) => (byte: number) =>
  timeAtByte(byte, indexes.map(([pos, timestamp]) => ({ pos, timestamp })), 1_000, 100)

it('knows by the index what of a film is loaded', () => {
  // a head of 200 bytes, then a scene as large as three quarters of the rest
  const time = at([[200, 0], [400, 50], [800, 60]])
  expect([0, 199, 200, 300, 400, 600, 900, 1_000].map(time)).toEqual([0, 0, 0, 25, 50, 55, 80, 100])
})

it('goes by the size of a film where the index ends, or where there is none', () => {
  expect([10, 100, 550, 1_000].map(at([[10, 0], [100, 10]]))).toEqual([0, 10, 55, 100])
  expect([0, 250, 1_000].map(at([]))).toEqual([0, 25, 100])
})
