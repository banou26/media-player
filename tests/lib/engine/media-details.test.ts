import type { FilmInit } from '../../../src/lib/engine/media-details'

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { decoderOf, detailsOf, soundOf } from '../../../src/lib/engine/media-details'

const words = (...values: number[]) => values.flatMap((value) => [value >>> 24, value >>> 16 & 255, value >>> 8 & 255, value & 255])
const ascii = (text: string) => [...text].map((character) => character.charCodeAt(0))
const box = (type: string, ...parts: number[][]) => {
  const body = parts.flat()
  return [...words(body.length + 8), ...ascii(type), ...body]
}
const PICTURE = box('stsd', words(0, 1), box('avc1', words(0, 1, 0, 0)))

/** The part of an init segment that describes AAC, as FFmpeg's mp4 muxer writes it, after a picture's. */
const aac = ({ channels, rate, bitrate }: { channels: number, rate: number, bitrate: number }) => {
  const esds = box('esds', words(0), [3, 128, 128, 128, 37, 0, 2, 0], [4, 128, 128, 128, 23, 0x40, 0x15, 0, 0, 0], words(bitrate, bitrate))
  const entry = box('mp4a', words(0, 1, 0, 0), [0, channels, 0, 16, 0, 0, 0, 0], [rate > 65535 ? 0 : rate >>> 8, rate > 65535 ? 0 : rate & 255, 0, 0], esds)
  return new Uint8Array([...PICTURE, ...box('stsd', words(0, 1), entry)]).buffer
}

describe('the sound an init segment holds', () => {
  // as measured on libav-wasm 0.8.21
  it.each([
    ['E-AC-3', { channels: 2, rate: 48000, bitrate: 196_000 }],
    ['PCM at 96 kHz', { channels: 2, rate: 96000, bitrate: 196_000 }],
    ['MP3 in mono at 22 kHz', { channels: 1, rate: 22050, bitrate: 132_300 }],
    ['PCM in mono at 8 kHz', { channels: 1, rate: 8000, bitrate: 48_000 }],
  ])('is not said when it is AAC made of %s', (_, track) => {
    expect(soundOf(aac(track))).toBeUndefined()
  })

  it.each([
    ['of a Matroska file, which gives no bit rate', { channels: 6, rate: 48000, bitrate: 0 }],
    ['of an mp4 file at 192 kb/s', { channels: 2, rate: 48000, bitrate: 192_000 }],
    ['in mono at 132.3 kb/s and a rate that allows more', { channels: 1, rate: 44100, bitrate: 132_300 }],
  ])('is the AAC %s', (_, track) => {
    expect(soundOf(aac(track))).toEqual({ codec: 'aac', channels: track.channels })
  })

  it('is none when there is only a picture', () => {
    expect(soundOf(new Uint8Array(PICTURE).buffer)).toBeUndefined()
  })
})

describe('a picture', () => {
  it.each([['smpte2084', true], ['arib-std-b67', true], ['bt709', false], ['unknown', false]])('of transfer %s: HDR %s', (colorTransfer, hdr) => {
    const metadata = { videoInfo: { width: 3840, height: 2160, codec: 'hevc', colorTransfer }, info: { input: { videoMimeType: 'hev1.2.4.L150.b0' } }, data: new ArrayBuffer(0) }
    expect(detailsOf(metadata as FilmInit, false)).toEqual({
      width: 3840, height: 2160, hdr, videoCodec: 'hevc', videoMimeType: 'hev1.2.4.L150.b0', software: false, sound: undefined,
    })
  })

  it.each([[0, 3840, 2160], [90, 2160, 3840], [180, 3840, 2160], [270, 2160, 3840]])('that has to be turned by %d degrees: %dx%d', (rotation, width, height) => {
    const metadata = { videoInfo: { width: 3840, height: 2160, rotation }, info: { input: {} }, data: new ArrayBuffer(0) }
    expect(detailsOf(metadata as FilmInit, false)).toMatchObject({ width, height, rotation })
  })
})

describe('who decodes a picture', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** Which pictures a browser says the graphics card can take. The last is a Firefox without a card for the format. */
  const ANSWERS = {
    'yes': () => true,
    'no': () => false,
    'yes up to 640x480': (pixels: number) => pixels <= 640 * 480,
  }
  const browser = (engine: 'Chromium' | 'Firefox' | 'Safari', answer: keyof typeof ANSWERS, supported = true) => {
    vi.stubGlobal('HTMLVideoElement', engine === 'Firefox' ? class { mozCaptureStream() {} } : class {})
    vi.stubGlobal('navigator', {
      vendor: { Chromium: 'Google Inc.', Firefox: '', Safari: 'Apple Computer, Inc.' }[engine],
      mediaCapabilities: {
        decodingInfo: async ({ video }: { video: { width: number, height: number } }) =>
          ({ supported, smooth: true, powerEfficient: ANSWERS[answer](video.width * video.height) }),
      },
    })
  }
  const decoder = (width: number, height: number, videoCodec = 'h264') => decoderOf({ width, height, videoCodec, videoMimeType: 'avc1.640028' }, 25)

  it.each([
    ['Chromium', 'yes', 1920, 1080, 'graphics card'],
    ['Chromium', 'yes', 640, 360, 'graphics card'],
    ['Chromium', 'yes', 640, 358, 'processor'],
    ['Chromium', 'no', 1920, 1080, 'processor'],
    ['Firefox', 'yes', 1920, 1080, 'graphics card'],
    ['Firefox', 'yes', 642, 480, 'graphics card'],
    ['Firefox', 'yes', 640, 480, undefined],
    ['Firefox', 'yes up to 640x480', 1920, 1080, 'processor'],
    ['Safari', 'yes', 320, 240, 'graphics card'],
    ['Safari', 'no', 1920, 1080, 'processor'],
  ] as const)('%s, which says %s, at %dx%d: %s', async (engine, answer, width, height, expected) => {
    browser(engine, answer)
    expect(await decoder(width, height)).toBe(expected)
  })

  it('is not said by a Firefox that hides the machine from pages', async () => {
    browser('Firefox', 'no')
    expect(await decoder(1920, 1080)).toBeUndefined()
  })

  it('is the graphics card for a small HEVC picture in Chromium, which has no decoder of its own for it', async () => {
    browser('Chromium', 'yes')
    expect(await decoder(320, 240, 'hevc')).toBe('graphics card')
  })

  it('is told by the picture as it lies in the file, which has 270 lines for one of 270x480 that a phone filmed upright', async () => {
    browser('Chromium', 'yes')
    const details = { width: 270, height: 480, videoCodec: 'h264', videoMimeType: 'avc1.640028' }
    expect(await decoderOf(details)).toBe('graphics card')
    expect(await decoderOf({ ...details, rotation: 90 })).toBe('processor')
  })

  it('is not said when the browser denies playing what it plays', async () => {
    browser('Chromium', 'no', false)
    expect(await decoder(1920, 1080)).toBeUndefined()
  })

  it('is the processor when the player does it, without a question', async () => {
    vi.stubGlobal('navigator', {})
    expect(await decoderOf({ width: 1920, height: 1080, videoMimeType: 'avc1.6e0028', software: true })).toBe('processor')
  })
})
