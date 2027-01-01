import type { RemuxerInput } from '@banou/media-player'

import { inputToRemuxerInput } from '@banou/media-player'
import { MediaSource } from '@banou/ponyfill/media-source'

import { libavPath, libavWorkerUrl } from '../asset-urls'
import { terminateRemuxer } from '../lib/engine/playback'
import { getTimeRanges, updateSourceBuffer } from '../lib/engine/source-buffer'
import { rest } from './links'

const AHEAD_SECONDS = 60
/** Of these a song needs one or two to begin and after most jumps. The decoder's own 2.5 MB take 3 s over 8 Mbit/s. */
const READ_BYTES = 256 * 1024

/** A song without the ID3 tag in front of it: the decoder knows a format by its first MB, and a cover can be larger. */
const withoutTag = async ({ length, read }: RemuxerInput): Promise<RemuxerInput> => {
  const [i, d, three, , , , ...sevens] = new Uint8Array(await read(0, 10))
  const start = i === 0x49 && d === 0x44 && three === 0x33 ? sevens.reduce((sum, bits) => sum * 128 + bits) + 10 : 0
  return { length: length - start, read: (offset, size) => read(offset + start, size) }
}

/**
 * Plays a song on an element through our own decoder. It converts all of it, also what the browser could decode, so that
 * damage stops no browser and silence fills every gap. Where it cannot go on the element fails, as with a source that the
 * browser reads by itself. It lets go of everything then, or once the returned function is called.
 */
export const decodeSong = (element: HTMLMediaElement, input: File | string) => {
  const closing = new AbortController()
  const { signal } = closing
  const mediaSource = new MediaSource()
  const opened = new Promise(resolve => mediaSource.addEventListener('sourceopen', resolve, { once: true }))
  const url = URL.createObjectURL(mediaSource)
  // an iPhone does not open it otherwise
  element.disableRemotePlayback = true
  element.src = url
  element.addEventListener('error', () => closing.abort(), { signal })
  signal.addEventListener('abort', () => {
    URL.revokeObjectURL(url)
    element.disableRemotePlayback = false
  })

  const play = async () => {
    const { length, read } = await withoutTag(await inputToRemuxerInput(typeof input === 'string' ? { url: input } : { blob: input }))
    let reached = 0
    let failure: unknown
    const { makeRemuxer } = await import('libav-wasm')
    const remuxer = await makeRemuxer({
      publicPath: await libavPath(), workerUrl: libavWorkerUrl, workerOptions: { type: 'module' },
      video: 'none', audioCodecs: [], lateAttachments: true, bufferSize: READ_BYTES, length,
      read: (offset: number, size: number) => {
        reached = Math.min(offset + size, length)
        return read(offset, size).catch(cause => {
          failure = cause
          throw cause
        })
      },
    })
    if (signal.aborted) return terminateRemuxer(remuxer)
    signal.addEventListener('abort', () => terminateRemuxer(remuxer))
    const [{ data: header, info, timestampOffset, videoInfo }] = await Promise.all([remuxer.init(), opened])
    if (videoInfo && element instanceof HTMLVideoElement) throw new Error('This is a film, not a song')

    const sourceBuffer = mediaSource.addSourceBuffer(`${info.output.mimeType}; codecs="${info.output.audioMimeType}"`)
    sourceBuffer.timestampOffset = timestampOffset
    const { appendBuffer, unbufferRange, endOfStream, setDuration } = updateSourceBuffer(sourceBuffer, mediaSource)
    // Raw TrueHD and Shorten do not name how long they are, and without a length it would be a live stream. Before the
    // header, or Safari says at first that it is 0 s long.
    const named = info.input.duration
    const place = element.currentTime
    await setDuration(named || length / 50_000)
    await appendBuffer(header)
    // Safari forgets a jump from before the header
    if (element.currentTime < place) element.currentTime = place

    // WMA begins up to 0.16 s late, which every browser goes over by itself
    const rangeAt = (time: number) => getTimeRanges(sourceBuffer).find(({ start, end }) => start <= Math.max(time, 0.25) && time < end)
    // up to where the reader has loaded, and from where on there is no more sound
    let next = NaN
    let last = Infinity
    let misses = 0
    let jump = () => {}
    element.addEventListener('seeking', () => jump(), { signal })

    while (!signal.aborted) {
      const jumped = new Promise<void>(resolve => { jump = resolve })
      const time = element.currentTime
      // Where a jump finds nothing, it looks for the last sound ever further back: a song can be cut, and many a one says
      // that it is a little longer than it is.
      const loaded = rangeAt(time)?.end
        ?? (time < last ? time : Math.max(getTimeRanges(sourceBuffer).at(-1)?.end ?? 0, 2 * last - time - 1))
      // or Safari shows an empty player
      if (!last) throw new Error('There is no sound')
      if (loaded >= last) await endOfStream()
      if (loaded >= last || loaded - time > AHEAD_SECONDS) {
        await Promise.race([rest(0.25), jumped])
        continue
      }

      const follows = next === loaded
      next = NaN
      failure = undefined
      try {
        const piece = await Promise.race([follows ? remuxer.read() : remuxer.seek(loaded), jumped])
        if (!piece) {
          // someone who drags goes through many places
          await rest(0.1)
          continue
        }
        // from there on the decoder gives silence for ALAC in CAF, and does not say so
        if (failure) throw failure
        const { data, pts, duration, finished } = piece
        const island = getTimeRanges(sourceBuffer).find(({ start }) => start > loaded)
        await appendBuffer(data)
        const end = rangeAt(loaded)?.end ?? loaded
        if (finished) last = end
        // the reader has not gone through what had been loaded after another jump
        next = island && end > island.start ? NaN : end
        if (!named) await setDuration((pts + duration) * length / reached)
        misses = 0
      } catch (cause) {
        // what is loaded plays on, and many a server fails now and then
        if (misses++ && loaded - element.currentTime < 0.5) {
          // which opens a source again that has ended
          await unbufferRange(0, Infinity)
          throw cause
        }
        await Promise.race([rest(1), jumped])
      }
    }
  }
  play().catch(async () => {
    await opened
    // the browser ends it by itself where it refuses what it was given
    if (mediaSource.readyState === 'open') mediaSource.endOfStream('network')
  })

  return () => closing.abort()
}
