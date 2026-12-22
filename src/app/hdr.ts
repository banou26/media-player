import type { HdrTransfer } from '../lib/engine/hdr-video'

const CURVES: Record<string, HdrTransfer> = { '\x10': 'smpte2084', '\x12': 'arib-std-b67' }
/** The curve as an MP4 names it, in a `colr` box, and a Matroska file, in its `Colour`. */
const NAMED = /colrncl[cx]\0.\0([\x10\x12])|U\xb0.{1,64}?U\xba\x81([\x10\x12])/s

/** Where a file tells what it holds: at its start, or in an MP4 that was never prepared for streaming after the film. */
const headerAt = async (file: Blob) => {
  for (let at = 0, box = 0; at + 16 <= file.size && box < 64; box++) {
    const view = new DataView(await file.slice(at, at + 16).arrayBuffer())
    const type = view.getUint32(4)
    if (!at && type !== 0x66747970 /* ftyp */) break
    if (type === 0x6d6f6f76 /* moov */) return at
    const size = view.getUint32(0)
    const length = size === 1 ? Number(view.getBigUint64(8)) : size
    if (length < 8) break
    at += length
  }
  return 0
}

/** The brightness curve of an HDR film, from its header, and undefined for any other. */
export const hdrTransfer = async (file: Blob) => {
  const at = await headerAt(file)
  const named = NAMED.exec(new TextDecoder('latin1').decode(await file.slice(at, at + 65_536).arrayBuffer()))
  return named ? CURVES[(named[1] ?? named[2])!] : undefined
}
