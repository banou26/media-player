const MOOF = 0x6d6f6f66
const TRAF = 0x74726166
const TFHD = 0x74666864
const TFDT = 0x74666474
const TRUN = 0x7472756e
const DURATION = 0x100
const OFFSET = 0x800
const NO_KEYFRAME = 0x10000
// what a trun may say of each sample, in this order: its duration, size, flags and composition offset
const SAMPLE_FIELDS = [DURATION, 0x200, 0x400, OFFSET]

/**
 * How long the samples of each track of a fragment last, and whether they begin with a keyframe that others follow. The rest is where the
 * fragment says something: at `start` when the first is decoded, at `samples` how long each lasts, and at `offsets` how much later each
 * is shown.
 */
const runsOf = (view: DataView) => {
  const runs: { track: number, keyed: boolean, durations: number[], start: number, samples: number[], offsets: number[] }[] = []
  let track = 0
  let start = 0
  let alike = 1
  const walk = (from: number, to: number) => {
    for (let at = from; at + 8 <= to; at += Math.max(8, view.getUint32(at))) {
      const type = view.getUint32(at + 4)
      if (type === MOOF || type === TRAF) walk(at + 8, at + view.getUint32(at))
      if (type === TFHD) {
        const flags = view.getUint32(at + 8)
        track = view.getUint32(at + 12)
        if (flags & 8) alike = view.getUint32(at + 16 + (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0))
      }
      if (type === TFDT) start = at + 12
      if (type !== TRUN) continue
      const flags = view.getUint32(at + 8)
      const first = at + 16 + (flags & 1 ? 4 : 0) + (flags & 4 ? 4 : 0)
      const size = 4 * SAMPLE_FIELDS.filter((field) => flags & field).length
      const samples = Array.from({ length: view.getUint32(at + 12) }, (_, i) => first + i * size)
      runs.push({
        track, start, samples,
        // the first sample has flags of its own then
        keyed: !!(flags & 4) && !(view.getUint32(first - 4) & NO_KEYFRAME),
        durations: samples.map((sample) => flags & DURATION ? view.getUint32(sample) : alike),
        offsets: flags & OFFSET ? samples.map((sample) => sample + size - 4) : [],
      })
    }
  }
  walk(0, view.byteLength)
  return runs
}

const isLong = (duration: number, durations: number[]) => duration > 50 * Math.min(...durations)

/**
 * The tracks of a fragment in which one sample lasts far longer than another, or is the only one, by their number. `share` is how much
 * of the track's time in the fragment it takes.
 */
export const longSamples = (data: ArrayBuffer) =>
  runsOf(new DataView(data)).flatMap(({ track, durations }) => {
    const longest = Math.max(...durations)
    if (durations.length !== 1 && !isLong(longest, durations)) return []
    return { track, share: longest / durations.reduce((sum, duration) => sum + duration) }
  })

/**
 * Has the first pictures behind a hole decoded behind it too. Matroska does not say when that is, and FFmpeg goes by the pictures before
 * them. So the first few, as many as can be out of order, are decoded before the hole, and the last of them lasts as long as it. Browsers
 * then drop the pictures up to the next keyframe, or take the film for that much longer (Chrome 151, Firefox 153, WebKit 26.5).
 */
export const decodeBehindHole = (data: ArrayBuffer) => {
  const view = new DataView(data)
  for (const { durations, start, samples, offsets } of runsOf(view)) {
    const last = durations.findIndex((duration) => isLong(duration, durations))
    if (last < 0) continue
    const hole = durations[last]! - Math.min(...durations)
    const moved = offsets.slice(0, last + 1)
    // sound has no offsets, and what is shown before the hole may last into it
    if (!moved.length || moved.some((offset) => view.getInt32(offset) < hole)) continue
    view.setBigUint64(start, view.getBigUint64(start) + BigInt(hole))
    view.setUint32(samples[last]!, durations[last]! - hole)
    for (const offset of moved) view.setInt32(offset, view.getInt32(offset) - hole)
  }
}

/**
 * Whether a fragment begins with a keyframe and then has pictures that are shown before it. Those can refer to pictures from before the
 * keyframe, which are missing after a jump to there.
 */
export const isOpenGroup = (data: ArrayBuffer) => {
  const view = new DataView(data)
  return runsOf(view).some(({ keyed, durations, offsets }) => {
    let decoded = 0
    return keyed && offsets.some((offset, i) => {
      const shown = decoded + view.getInt32(offset)
      decoded += durations[i]!
      return shown < view.getInt32(offsets[0]!)
    })
  })
}
