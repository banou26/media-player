import type { MediaIndex } from '../engine'

/** When a film gets to a byte of its file: by its index, which starts behind its head and can end early or be empty, and else in proportion. */
export const timeAtByte = (byte: number, indexes: MediaIndex[], size: number, duration: number) => {
  const next = indexes.findIndex(({ pos }) => pos > byte)
  if (next === 0) return 0
  const from = indexes.at(next < 0 ? -1 : next - 1) ?? { pos: 0, timestamp: 0 }
  const to = indexes[next] ?? { pos: size, timestamp: duration }
  return from.timestamp + (byte - from.pos) / (to.pos - from.pos) * (to.timestamp - from.timestamp)
}
