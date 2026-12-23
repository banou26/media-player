// A picture without sound still needs a seekable media timeline. Feed the same MSE
// buffer as real audio, without a second timer or shadowing DOM media methods.
// AAC-LC stereo silence at 48 kHz, one raw_data_block per 1024 samples.
const rate = 48000
const samples = 1024
const silence = [0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c]
export const words = (...values: number[]) => values.flatMap(n => [n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255])
const ascii = (s: string) => Array.from(s, c => c.charCodeAt(0))
const box = (type: string, ...parts: number[][]) => {
  const body = parts.flat()
  return [...words(body.length + 8), ...ascii(type), ...body]
}

export const silentMime = 'audio/mp4; codecs="mp4a.40.2"'

export const silentInit = () => {
  const matrix = words(65536, 0, 0, 0, 65536, 0, 0, 0, 1 << 30)
  const esds = box('esds', words(0),
    [3, 25, 0, 1, 0, 4, 17, 0x40, 0x15, 0, 0, 0], words(0, 0),
    [5, 2, 0x11, 0x90, 6, 1, 2])
  const sample = box('mp4a', words(0, 1, 0, 0, 0x20010, 0, rate << 16), esds)
  const stbl = box('stbl', box('stsd', words(0, 1), sample), box('stts', words(0, 0)),
    box('stsc', words(0, 0)), box('stsz', words(0, 0, 0)), box('stco', words(0, 0)))
  const dinf = box('dinf', box('dref', words(0, 1), box('url ', words(1))))
  const mdia = box('mdia', box('mdhd', words(0, 0, 0, rate, 0, 0x55c40000)),
    box('hdlr', words(0, 0), ascii('soun'), words(0, 0, 0), [0]),
    box('minf', box('smhd', words(0, 0)), dinf, stbl))
  const moov = box('moov',
    box('mvhd', words(0, 0, 0, rate, 0, 65536, 1 << 24, 0, 0), matrix, words(0, 0, 0, 0, 0, 0, 2)),
    box('trak', box('tkhd', words(3, 0, 0, 1, 0, 0, 0, 0, 0, 1 << 24), matrix, words(0, 0)), mdia),
    box('mvex', box('trex', words(0, 1, 1, samples, silence.length, 0))))
  return new Uint8Array([...box('ftyp', ascii('iso6'), words(0), ascii('iso6mp41')), ...moov]).buffer
}

/** A short fragment at the requested content time, none at `end`. Keep the last sample inside the movie duration. */
export const silentFragment = (time: number, end: number) => {
  // SourceBuffer rounds timestamps to microseconds. Flooring 3.999999
  // would keep re-appending a one-sample tail instead of signalling EOF.
  const start = Math.round(time * rate)
  const length = Math.min(96 * samples, Math.round(end * rate) - start)
  if (length <= 0) return
  const count = Math.ceil(length / samples)
  const durations = Array.from({ length: count }, (_, i) => Math.min(samples, length - i * samples))
  const moof = (offset: number) => box('moof', box('mfhd', words(0, 1 + Math.floor(start / samples))),
    box('traf', box('tfhd', words(0x020000, 1)), box('tfdt', words(1 << 24, start / 2 ** 32, start)),
      box('trun', words(0x101, count, offset, ...durations))))
  const data = box('mdat', ...durations.map(() => silence))
  return { data: new Uint8Array([...moof(moof(0).length + 8), ...data]).buffer, duration: length / rate }
}
