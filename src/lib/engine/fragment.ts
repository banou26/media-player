const MOOF = 0x6d6f6f66
const TRAF = 0x74726166
const TFHD = 0x74666864
const TFDT = 0x74666474
const TRUN = 0x7472756e
const DURATION = 0x100
const FLAGS = 0x400
const OFFSET = 0x800
const NO_KEYFRAME = 0x10000
// what a trun may say of each sample, in this order: its duration, size, flags and composition offset
const SAMPLE_FIELDS = [DURATION, 0x200, FLAGS, OFFSET]

/**
 * How long the samples of each track of a fragment last, when each is shown, and whether they begin with a keyframe that others follow. The
 * rest is where the fragment says something: at `start` when the first is decoded, at `samples` how long each lasts, and at `offsets` how
 * much later each is shown.
 */
const runsOf = (view: DataView) => {
  const runs: { track: number, keyed: boolean, continuation: boolean, durations: number[], shown: number[], start: number, samples: number[], offsets: number[] }[] = []
  let track = 0
  let start = 0
  let alike = 1
  let defaultFlags = 0
  const walk = (from: number, to: number) => {
    for (let at = from; at + 8 <= to; at += Math.max(8, view.getUint32(at))) {
      const type = view.getUint32(at + 4)
      if (type === MOOF || type === TRAF) walk(at + 8, at + view.getUint32(at))
      if (type === TFHD) {
        const flags = view.getUint32(at + 8)
        track = view.getUint32(at + 12)
        const defaults = at + 16 + (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0)
        if (flags & 8) alike = view.getUint32(defaults)
        defaultFlags = flags & 0x20 ? view.getUint32(defaults + (flags & 8 ? 4 : 0) + (flags & 0x10 ? 4 : 0)) : 0
      }
      if (type === TFDT) start = at + 12
      if (type !== TRUN) continue
      const flags = view.getUint32(at + 8)
      const first = at + 16 + (flags & 1 ? 4 : 0) + (flags & 4 ? 4 : 0)
      const size = 4 * SAMPLE_FIELDS.filter((field) => flags & field).length
      const samples = Array.from({ length: view.getUint32(at + 12) }, (_, i) => first + i * size)
      const durations = samples.map((sample) => flags & DURATION ? view.getUint32(sample) : alike)
      const offsets = flags & OFFSET ? samples.map((sample) => sample + size - 4) : []
      let decoded = Number(view.getBigUint64(start))
      const shown = durations.map((duration, i) => {
        decoded += duration
        return decoded - duration + (offsets.length ? view.getInt32(offsets[i]!) : 0)
      })
      // the first sample has flags of its own then
      const keyed = !!(flags & 4) && !(view.getUint32(first - 4) & NO_KEYFRAME)
      const continuation = !!(defaultFlags & NO_KEYFRAME) && !keyed && !(flags & FLAGS)
      runs.push({ track, keyed, continuation, durations, shown, start, samples, offsets })
    }
  }
  walk(0, view.byteLength)
  return runs
}

const isLong = (duration: number, durations: number[]) => duration > 50 * Math.min(...durations)

/** Records gaps by end time. Reading from another keyframe can reveal a different span of the same gap. */
export const addHole = (holes: Map<number, number>, start: number, end: number) => {
  for (const [otherEnd, otherStart] of holes) {
    if (otherEnd < start - 0.05 || otherStart > end + 0.05) continue
    holes.delete(otherEnd)
    start = Math.min(start, otherStart)
    end = Math.max(end, otherEnd)
  }
  holes.set(end, start)
}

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
 * An open group has pictures shown before its keyframe. They may refer to pictures missing after a seek.
 * A continuation has no keyframe. Leave unknown flags and runs with individual sample flags to the browser.
 */
export const groupOf = (data: ArrayBuffer) => {
  const runs = runsOf(new DataView(data))
  const pictures = runs.find(({ keyed }) => keyed)?.shown
  if (pictures) return pictures.some((time) => time < pictures[0]!) ? 'open' : 'closed'
  return runs.some(({ continuation }) => continuation) ? 'continuation' : undefined
}

/**
 * Keeps the groups of pictures whole that a browser has. It drops all that follows in a group where a picture is replaced, also when another
 * one only lasts into it, and Chromium 151 still calls that loaded.
 *
 * The function this returns is given each fragment before the browser is, and tells what it holds: `whole` groups, or the `rest` of one, where a
 * group that the browser had begins right behind it. By then the fragment's pictures end: in whole milliseconds, as Matroska's are, those of
 * one group in five end a millisecond late.
 */
export const groupKeeper = () => {
  const begins = new Map<number, Set<number>>()
  return (data: ArrayBuffer): 'whole' | 'rest' | undefined => {
    const view = new DataView(data)
    let begun: boolean | undefined
    let ended = true
    for (const { track, keyed, durations, shown, start } of runsOf(view)) {
      if (keyed) begins.set(track, (begins.get(track) ?? new Set()).add(Math.min(...shown)))
      // sound has no groups, nor have pictures that are keyframes all
      const known = begins.get(track)
      if (!known) continue
      const ends = shown.map((time, i) => time + durations[i]!)
      const end = Math.max(...ends)
      const next = [...known].find((time) => Math.abs(time - end) < durations[ends.indexOf(end)]! / 2)
      begun ??= keyed
      ended = next !== undefined
      if (next !== undefined && next < end) view.setBigUint64(start, view.getBigUint64(start) - BigInt(end - next))
    }
    return !ended ? undefined : begun === false ? 'rest' : 'whole'
  }
}
