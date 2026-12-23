const MOOF = 0x6d6f6f66
const TRAF = 0x74726166
const TFHD = 0x74666864
const TRUN = 0x7472756e
// what a trun may say of each sample, in this order: its duration, size, flags and composition offset
const SAMPLE_FIELDS = [0x100, 0x200, 0x400, 0x800]
const SAMPLE_DURATION = SAMPLE_FIELDS[0]!

/**
 * The tracks of a fragment in which one sample lasts far longer than another, or is the only one, by their number. `share` is how much
 * of the track's time in the fragment it takes.
 */
export const longSamples = (data: ArrayBuffer) => {
  const view = new DataView(data)
  const found: { track: number, share: number }[] = []
  let track = 0
  const walk = (from: number, to: number) => {
    for (let at = from; at + 8 <= to; at += Math.max(8, view.getUint32(at))) {
      const type = view.getUint32(at + 4)
      if (type === MOOF || type === TRAF) walk(at + 8, at + view.getUint32(at))
      if (type === TFHD) track = view.getUint32(at + 12)
      if (type !== TRUN) continue
      const flags = view.getUint32(at + 8)
      const count = view.getUint32(at + 12)
      if (count === 1) found.push({ track, share: 1 })
      // else they are all alike
      if (count === 1 || !(flags & SAMPLE_DURATION)) continue
      const first = at + 16 + (flags & 1 ? 4 : 0) + (flags & 4 ? 4 : 0)
      const size = 4 * SAMPLE_FIELDS.filter((field) => flags & field).length
      const durations = Array.from({ length: count }, (_, i) => view.getUint32(first + i * size))
      const longest = Math.max(...durations)
      if (longest > 50 * Math.min(...durations)) found.push({ track, share: longest / durations.reduce((sum, duration) => sum + duration) })
    }
  }
  walk(0, data.byteLength)
  return found
}
