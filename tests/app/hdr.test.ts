/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vite-plus/test'

import { hdrTransfer } from '../../src/app/hdr'

const fixture = (name: string) => new Blob([readFileSync(join(import.meta.dirname, '../../public', name))])

it('finds the curve an HDR film names, and none in any other', async () => {
  for (const name of ['native-hdr-pq.webm', 'software-hdr-pq.mkv']) expect(await hdrTransfer(fixture(name)), name).toBe('smpte2084')
  for (const name of ['test-video.mkv', 'test-video.mp4', 'picture-wide.mkv']) expect(await hdrTransfer(fixture(name)), name).toBeUndefined()
  expect(await hdrTransfer(new Blob())).toBeUndefined()
})

/** A box of an MP4, whose size is written in 32 bits, or in 64 as in a file of many gigabytes. */
const box = (type: string, body: string, wide = false) => {
  const head = new DataView(new ArrayBuffer(wide ? 16 : 8))
  head.setUint32(0, wide ? 1 : 8 + body.length)
  for (let i = 0; i < 4; i++) head.setUint8(4 + i, type.charCodeAt(i))
  if (wide) head.setBigUint64(8, BigInt(16 + body.length))
  return new Blob([head, Uint8Array.from(body, letter => letter.charCodeAt(0))])
}
const colr = (transfer: string, type = 'nclx') => box('colr', type + '\0\x09\0' + transfer + '\0\x09\x80')

it('finds it in an MP4 whose header comes after the film', async () => {
  const film = 'x'.repeat(200_000)
  for (const wide of [false, true]) {
    for (const [curve, name] of [['\x10', 'smpte2084'], ['\x12', 'arib-std-b67'], ['\x01', undefined]] as const) {
      const moov = box('moov', await colr(curve).text() + 'x'.repeat(100))
      expect(await hdrTransfer(new Blob([box('ftyp', 'isom'), box('mdat', film, wide), moov]))).toBe(name)
    }
  }
  // what an iPhone writes
  expect(await hdrTransfer(new Blob([box('ftyp', 'qt  '), box('moov', await colr('\x12', 'nclc').text())]))).toBe('arib-std-b67')
  // cut off in the middle, and a size that leads nowhere
  expect(await hdrTransfer(new Blob([box('ftyp', 'isom'), box('mdat', film).slice(0, 1000)]))).toBeUndefined()
  expect(await hdrTransfer(new Blob([box('ftyp', 'isom'), new Uint8Array(40)]))).toBeUndefined()
})
