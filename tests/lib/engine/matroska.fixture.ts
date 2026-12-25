/** One packet of a film: its element in the file, its data, its track, its time in seconds, and whether it is a keyframe. */
export type Packet = { element: number, data: number, size: number, track: number, time: number, key: boolean }

const SEGMENT = 0x18538067
const INFO = 0x1549a966
const DURATION = 0x4489
const TRACKS = 0x1654ae6b
const TRACK_ENTRY = 0xae
const CLUSTER = 0x1f43b675
const TIMESTAMP = 0xe7
const SIMPLE_BLOCK = 0xa3
const BLOCK_GROUP = 0xa0
const BLOCK = 0xa1
const VOID = 0xec

/** A film of public/, and where its tracks and its packets lie, for a test that damages it. */
export const openFilm = async (name: string) => {
  const bytes = new Uint8Array(await (await fetch('/' + name)).arrayBuffer())
  const packets: Packet[] = []
  const tracks: Pick<Packet, 'element'>[] = []
  // an id keeps the marker of its length, a size does not
  const number = (at: number, id = false) => {
    const length = Math.clz32(bytes[at]!) - 23
    let value = id ? bytes[at]! : bytes[at]! & (0xff >> length)
    for (let i = 1; i < length; i++) value = value * 256 + bytes[at + i]!
    return { value, length }
  }
  let segment = 0
  let duration = 0
  let cluster = 0
  let group = 0
  const walk = (from: number, to: number) => {
    for (let at = from; at < to;) {
      const id = number(at, true)
      const size = number(at + id.length)
      const start = at + id.length + size.length
      const end = start + size.value
      if (id.value === SEGMENT) segment = at
      if (id.value === DURATION) duration = start
      if (id.value === BLOCK_GROUP) group = at
      if (id.value === TRACK_ENTRY) tracks.push({ element: at })
      if ([SEGMENT, INFO, TRACKS, CLUSTER, BLOCK_GROUP].includes(id.value)) walk(start, end)
      if (id.value === TIMESTAMP) cluster = bytes.subarray(start, end).reduce((time, byte) => time * 256 + byte, 0)
      if (id.value === SIMPLE_BLOCK || id.value === BLOCK) {
        const view = new DataView(bytes.buffer, start)
        packets.push({
          element: id.value === BLOCK ? group : at, data: start + 4, size: size.value - 4,
          track: bytes[start]! & 127, time: (cluster + view.getInt16(1)) / 1000, key: !!(view.getUint8(3) & 128),
        })
      }
      at = end
    }
  }
  walk(0, bytes.length)
  const drop = ({ element }: Pick<Packet, 'element'>) => { bytes[element] = VOID }
  /** Has the film say that it lasts this long, as one that was cut off names its old length. */
  const nameLength = (seconds: number) => { new DataView(bytes.buffer).setFloat64(duration, seconds * 1000) }
  /** The film with one more keyframe behind its end. */
  const append = async (track: number, time: number, data: Uint8Array<ArrayBuffer>) => {
    // of eight bytes, the first being their marker
    const size = (value: number) => [1, 0, 0, 0, value >>> 24, value >>> 16, value >>> 8, value]
    const block = [SIMPLE_BLOCK, ...size(data.length + 4), 128 | track, 0, 0, 128]
    const packet = [TIMESTAMP, 0x82, time * 1000 >> 8, time * 1000, ...block]
    const head = [0x1f, 0x43, 0xb6, 0x75, ...size(packet.length + data.length), ...packet]
    // all ones: the film goes on for as long as there is more of it
    bytes.fill(255, segment + 5, segment + 12)
    return new Uint8Array(await new Blob([bytes, new Uint8Array(head), data]).arrayBuffer())
  }
  return { bytes, tracks, packets, drop, append, nameLength }
}
