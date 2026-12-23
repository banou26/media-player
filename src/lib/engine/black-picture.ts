import { words } from './silent-audio'
import { getTimeRanges, updateSourceBuffer } from './source-buffer'

/** Whether an element failed for want of a sound output. What it has loaded plays on. */
export const isUnheard = (error: unknown) => String((error as Error | null)?.message).includes('OnMediaSinkAudioError')

// Firefox fails like that where there is only sound, and plays on in silence where there is a picture too. This is the
// least of one: black, 16 x 16 pixels, in the codec that every Firefox decodes by itself.
const head = new Uint8Array([
  0x1a, 0x45, 0xdf, 0xa3, 0x87, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d,
  0x18, 0x53, 0x80, 0x67, 0xff,
  0x15, 0x49, 0xa9, 0x66, 0x87, 0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40,
  0x16, 0x54, 0xae, 0x6b, 0x9b, 0xae, 0x99, 0xd7, 0x81, 0x01, 0x73, 0xc5, 0x81, 0x01, 0x83, 0x81, 0x01,
  0x86, 0x85, 0x56, 0x5f, 0x56, 0x50, 0x38, 0xe0, 0x86, 0xb0, 0x81, 0x10, 0xba, 0x81, 0x10,
])
const frame = [
  0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, 0x10, 0x00, 0x10, 0x00, 0x00, 0x47, 0x08, 0x85, 0x85, 0x88,
  0x99, 0x84, 0x88, 0x02, 0x02, 0x00, 0x0c, 0x0d, 0x60, 0x00, 0xfe, 0xff, 0xab, 0x50, 0x80,
]
/** A WebM cluster with that frame, from one time to another in milliseconds. */
const cluster = (from: number, to: number) => [
  0x1f, 0x43, 0xb6, 0x75, 0xb3, 0xe7, 0x84, ...words(from),
  0xa0, 0xab, 0xa1, 0xa3, 0x81, 0, 0, 0, ...frame, 0x9b, 0x84, ...words(to - from),
]

/** Adds a black picture to a source that has only sound. */
export const addBlackPicture = (mediaSource: MediaSource) => {
  const sourceBuffer = mediaSource.addSourceBuffer('video/webm; codecs="vp8"')
  const { appendBuffer } = updateSourceBuffer(sourceBuffer, mediaSource)
  return {
    start: () => appendBuffer(head),
    /**
     * Puts the picture beside the sound of a stretch. Only where it is not yet, since Firefox never ends a film whose
     * last frame it gets a second time, and four times a second, since one frame drops an old one that begins in it, and
     * Firefox stops for good at a gap of more than half a second.
     */
    cover: async (from: number, to: number) => {
      const start = getTimeRanges(sourceBuffer).find((range) => range.start <= from && from < range.end)?.end ?? from
      const end = Math.floor(to * 1000)
      const clusters: number[] = []
      for (let at = Math.floor(Math.max(0, start) * 1000); at < end; at += 250) clusters.push(...cluster(at, Math.min(at + 250, end)))
      if (clusters.length) await appendBuffer(new Uint8Array(clusters))
    },
  }
}
