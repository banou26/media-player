/// <reference types="node" />
import { expect, it } from 'vite-plus/test'

import { pictureInFile } from '../../../src/lib/engine/file-picture'

const box = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + body.length)
  head.write(type, 4)
  return Buffer.concat([head, body])
}

/** A track with the four numbers of its matrix that turn and mirror, and its format. One of sound has no width. */
const track = (version: number, numbers: readonly number[], width: number, format = 'apch') => {
  const body = Buffer.alloc(version ? 96 : 84)
  const matrix = version ? 52 : 40
  body[0] = version
  for (const [index, offset] of [0, 4, 12, 16].entries()) body.writeInt32BE(numbers[index]! * 0x10000, matrix + offset)
  body.writeUInt32BE(width * 0x10000, matrix + 36)
  const table = box('stbl', box('stsd', Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), box(format, Buffer.alloc(80))), box('stts', Buffer.alloc(20_000)))
  return box('trak', box('tkhd', body), box('mdia', box('mdhd', Buffer.alloc(24)), box('minf', box('vmhd', Buffer.alloc(12)), table)))
}

const TURNED = [0, 1, -1, 0]

const reader = (file: Buffer) => {
  const reads: number[] = []
  return {
    reads,
    read: async (offset: number, size: number) => {
      reads.push(offset)
      return Uint8Array.from(file.subarray(offset, offset + size)).buffer
    },
  }
}

// as a phone writes it: the head behind the film
const film = (...tracks: Buffer[]) =>
  Buffer.concat([box('ftyp', Buffer.alloc(16)), box('wide'), box('mdat', Buffer.alloc(100_000)), box('moov', box('mvhd', Buffer.alloc(100)), ...tracks)])

it('reads the turn and the format of the picture from the head of a film, in few reads', async () => {
  for (const [turn, matrix, mirrored] of [
    [0, [1, 0, 0, 1], [-1, 0, 0, 1]], [90, [0, 1, -1, 0], [0, 1, 1, 0]],
    [180, [-1, 0, 0, -1], [1, 0, 0, -1]], [270, [0, -1, 1, 0], [0, -1, -1, 0]],
  ] as const) {
    for (const version of [0, 1]) {
      for (const numbers of [matrix, mirrored]) {
        const { read, reads } = reader(film(track(version, TURNED, 0, 'mp4a'), track(version, numbers, 1280)))
        expect(await pictureInFile(read), `${numbers} in version ${version}`).toEqual({ turn, format: 'apch' })
        expect(reads.length).toBeLessThanOrEqual(3)
      }
    }
  }
})

it('says nothing of a file that ends early, has no picture or is of another kind', async () => {
  const whole = film(track(0, TURNED, 0), track(0, TURNED, 1280))
  const seen = new Set<string>()
  for (let length = 0; length < whole.length; length += 61) seen.add(JSON.stringify(await pictureInFile(reader(whole.subarray(0, length)).read)))
  expect(seen).toEqual(new Set([undefined, '{"turn":90,"format":"apch"}']))
  expect(await pictureInFile(reader(film(track(0, TURNED, 0))).read)).toBeUndefined()
  const matroska = reader(Buffer.concat([Buffer.from('1a45dfa3', 'hex'), whole]))
  expect(await pictureInFile(matroska.read)).toBeUndefined()
  expect(matroska.reads).toEqual([0])
})
