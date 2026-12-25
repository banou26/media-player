const CHUNK = 4096

/**
 * What an mp4 or a mov says of its picture: the four letters of its format, and how far it asks to be turned, in degrees
 * clockwise: 0, 90, 180 or 270. A phone held upright films a picture that lies on its side. Nothing for any other file.
 * The answer mostly takes one read or two.
 */
export const pictureInFile = async (read: (offset: number, size: number) => Promise<ArrayBuffer>) => {
  let turn: number | undefined
  let from = 0
  let view = new DataView(await read(0, CHUNK))
  const name = (at: number) => String.fromCharCode(...new Uint8Array(view.buffer, at, 4))
  // the boxes of the file one after the other, and once at its `moov`, those in there
  for (let at = 0, end = Infinity, box = 0; at < end && box < 64; box++) {
    // the longest `tkhd` has 104 bytes
    if (at + 104 > from + view.byteLength) view = new DataView(await read(from = at, CHUNK))
    const start = at - from
    if (start + 16 > view.byteLength) break
    const [short, type] = [view.getUint32(start), name(start + 4)]
    if (!at && type !== 'ftyp') break
    const size = short === 1 ? Number(view.getBigUint64(start + 8)) : short || Infinity
    if (type === 'moov') end = at + size
    // the turn of a picture alone, which has a width
    const matrix = start + (view.getUint8(start + 8) ? 60 : 48)
    if (type === 'tkhd' && matrix + 40 <= view.byteLength && view.getUint32(matrix + 36)) {
      const [a, b, c, d] = [0, 4, 12, 16].map((offset) => view.getInt32(matrix + offset)) as [number, number, number, number]
      // mirrored as well, it stands upright with the turn alone
      const quarters = Math.round(Math.atan2(b, a * d < b * c ? -a : a) / (Math.PI / 2))
      turn = (quarters * 90 + 360) % 360
    }
    // a track of sound comes without a turn
    if (type === 'stsd' && turn !== undefined && start + 24 <= view.byteLength) return { turn, format: name(start + 20) }
    at += ['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type) ? 8 : size
  }
}
