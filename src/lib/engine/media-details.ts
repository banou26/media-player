import type { RemuxerInitResult } from 'libav-wasm'

import { isGecko } from './picture-in-picture'
import { turnedSize } from './video-surface'

/** What libav-wasm tells of a film. Without a picture it opens a file only with `video: 'none'`. */
export type FilmInit = RemuxerInitResult & Required<Pick<RemuxerInitResult, 'videoInfo'>>

/** What is known of a media, for its viewer to read. A field is absent when it is not known. */
export type MediaDetails = {
  /** The picture's size in pixels, the right way up. */
  width: number
  height: number
  /** How far the file's picture is turned for that, in degrees clockwise. One that a phone filmed upright lies on its side. */
  rotation?: 0 | 90 | 180 | 270
  hdr?: boolean
  /** FFmpeg's name of the format, such as `h264` or `mpeg2video`. */
  videoCodec?: string
  /** The codec string a browser plays the picture by. */
  videoMimeType?: string
  /** True when the player decodes the picture itself, without the browser. */
  software?: boolean
  /**
   * The audio track playing, by FFmpeg's name of its format, such as `aac` or `eac3`. Absent as well for one libav had
   * to convert for this browser, since it does not say from what.
   */
  sound?: { codec: string, channels: number }
}

/** What libav-wasm can put in an mp4 as it is, by its name there. */
const SOUNDS: Readonly<Record<string, string>> = { mp4a: 'aac', Opus: 'opus', fLaC: 'flac', 'ac-3': 'ac3', 'ec-3': 'eac3' }
const SOUND_ENTRY = new RegExp(`stsd[^]{12}(${Object.keys(SOUNDS).join('|')})`)

/**
 * The sound of a file, from the init segment libav-wasm made of it. Sound it converts it calls AAC throughout, as if the
 * file held that, with two channels at most. Only the bit rate it asks of its encoder tells them apart: 196 kb/s, or
 * AAC's most where that is less, 6 bits for each sample of each channel (0.8.21, measured 2026-12-22 on DTS, TrueHD,
 * Dolby, Vorbis, MP2, MP3, PCM and 7.1 AAC).
 */
export const soundOf = (init: ArrayBuffer): MediaDetails['sound'] => {
  const text = new TextDecoder('latin1').decode(init)
  const entry = SOUND_ENTRY.exec(text)
  if (!entry) return undefined
  const view = new DataView(init)
  const channels = view.getUint16(entry.index + 36)
  if (entry[1] === 'mp4a') {
    // written as 0 from 65536 Hz on
    const rate = view.getUint16(entry.index + 44) || Infinity
    const bitrate = view.getUint32(text.indexOf('esds', entry.index) + 30)
    if (bitrate === Math.min(196_000, 6 * channels * rate)) return undefined
  }
  return { codec: SOUNDS[entry[1]!]!, channels }
}

export const detailsOf = ({ videoInfo, info, data }: FilmInit, software: boolean): MediaDetails => ({
  ...turnedSize(videoInfo, videoInfo.rotation),
  rotation: videoInfo.rotation,
  hdr: videoInfo.colorTransfer === 'smpte2084' || videoInfo.colorTransfer === 'arib-std-b67',
  videoCodec: videoInfo.codec,
  videoMimeType: info.input.videoMimeType,
  software,
  sound: soundOf(data),
})

/** What this browser says of playing a picture. Rejects where it cannot be asked. */
export const decodingInfo = async (codec: string, width: number, height: number, framerate: number) =>
  navigator.mediaCapabilities.decodingInfo({
    type: 'media-source',
    video: { contentType: `video/mp4; codecs="${codec}"`, width, height, bitrate: 100_000, framerate },
  })

/**
 * Who decodes the picture, undefined when that cannot be told. A browser never names the decoder it uses, only whether
 * the graphics card could take the picture (read in the three sources, 2026-12-22):
 * - Chromium still takes its own decoder under 360 lines, but it has none for HEVC.
 * - Firefox says yes to any picture up to 640x480, and no to every one while it hides the machine from pages
 *   (`resistFingerprinting`), which its answer for one of that size gives away.
 */
export const decoderOf = async (details: MediaDetails, frameRate = 30) => {
  const { rotation, videoCodec, videoMimeType, software } = details
  if (software) return 'processor'
  if (!videoMimeType) return undefined
  // a decoder gets the picture as it lies in the file
  const { width, height } = turnedSize(details, rotation)
  const { supported, powerEfficient } = await decodingInfo(videoMimeType, width, height, frameRate)
  if (!supported) return undefined
  if (isGecko()) {
    if (width * height <= 640 * 480) return undefined
    if (!powerEfficient && !(await decodingInfo(videoMimeType, 640, 480, frameRate)).powerEfficient) return undefined
  }
  if (navigator.vendor === 'Google Inc.' && height < 360 && videoCodec !== 'hevc') return 'processor'
  return powerEfficient ? 'graphics card' : 'processor'
}
