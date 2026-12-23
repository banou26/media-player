const [FTYP, MOOV, TRAK, TKHD] = [0x66747970, 0x6d6f6f76, 0x7472616b, 0x746b6864]
const CHUNK = 4096

/**
 * How far an mp4 or a mov asks for its picture to be turned, in degrees clockwise: 0, 90, 180 or 270. A phone held
 * upright films a picture that lies on its side. 0 for any other file. The answer mostly takes one read or two.
 */
export const turnInFile = async (read: (offset: number, size: number) => Promise<ArrayBuffer>) => {
  let from = 0
  let view = new DataView(await read(0, CHUNK))
  // the boxes of the file one after the other, and once at its `moov`, those in there
  for (let at = 0, end = Infinity, box = 0; at < end && box < 64; box++) {
    // the longest `tkhd` has 104 bytes
    if (at + 104 > from + view.byteLength) view = new DataView(await read(from = at, CHUNK))
    const start = at - from
    if (start + 16 > view.byteLength) break
    const [short, type] = [view.getUint32(start), view.getUint32(start + 4)]
    if (!at && type !== FTYP) break
    const size = short === 1 ? Number(view.getBigUint64(start + 8)) : short || Infinity
    if (type === MOOV) end = at + size
    // the turn of a picture alone, which has a width
    const matrix = start + (view.getUint8(start + 8) ? 60 : 48)
    if (type === TKHD && matrix + 40 <= view.byteLength && view.getUint32(matrix + 36)) {
      const [a, b, c, d] = [0, 4, 12, 16].map((offset) => view.getInt32(matrix + offset)) as [number, number, number, number]
      // mirrored as well, it stands upright with the turn alone
      const quarters = Math.round(Math.atan2(b, a * d < b * c ? -a : a) / (Math.PI / 2))
      return (quarters * 90 + 360) % 360
    }
    at += type === MOOV || type === TRAK ? 8 : size
  }
  return 0
}
