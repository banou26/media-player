import type { FilmInit } from '../../../src/lib/engine/media-details'

import { makeRemuxer } from 'libav-wasm'
import { describe, expect, it } from 'vite-plus/test'

import { playerAssets } from '../../../src/asset-urls'
import { detailsOf } from '../../../src/lib/engine/media-details'

const details = async (fixture: string, audioCodecs?: string[]) => {
  const bytes = await (await fetch(fixture)).arrayBuffer()
  const remuxer = await makeRemuxer({
    publicPath: playerAssets.publicPath,
    workerUrl: playerAssets.libavWorkerUrl,
    workerOptions: { type: 'module' },
    length: bytes.byteLength,
    read: async (offset, size) => bytes.slice(offset, offset + size),
    audioCodecs,
  })
  try {
    return detailsOf(await remuxer.init() as FilmInit, false)
  } finally {
    remuxer.worker.terminate()
  }
}

describe('what libav-wasm says of a file', () => {
  it.each([
    ['/test-video.mkv', { videoCodec: 'h264', hdr: false, sound: { codec: 'aac', channels: 1 } }],
    ['/normalizer-aac.mp4', { videoCodec: 'h264', sound: { codec: 'aac', channels: 2 } }],
    ['/normalizer-flac.mkv', { videoCodec: 'h264', sound: { codec: 'flac', channels: 2 } }],
    ['/normalizer-opus.webm', { videoCodec: 'vp9', videoMimeType: expect.stringMatching(/^vp09\./), sound: { codec: 'opus', channels: 2 } }],
    ['/software-hdr-pq.mkv', { hdr: true, sound: undefined }],
  ])('is read right for %s', async (fixture, expected) => {
    expect(await details(fixture)).toMatchObject(expected)
  })

  it('names the 5.1 of a file whose sound it leaves as it is, and nothing once it has converted that', async () => {
    expect((await details('/eac3-tone.mkv', ['aac', 'eac3'])).sound).toEqual({ codec: 'eac3', channels: 6 })
    expect((await details('/eac3-tone.mkv', ['aac'])).sound).toBeUndefined()
  })
})
