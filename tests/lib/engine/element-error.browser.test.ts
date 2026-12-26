import { afterEach, describe, expect, it, onTestFinished, vi } from 'vite-plus/test'

import { playerAssets } from '../../../src/asset-urls'
import { startPlayback } from '../../../src/lib/engine'
import { MediaElementError, isMediaElementError } from '../../../src/lib/engine/playback'

afterEach(() => { vi.restoreAllMocks() })

/**
 * The element's own error is the only place the real reason lives.
 *
 * `MediaError` is terminal: the element never plays again. The pipeline used to keep pumping into it
 * anyway, and every append after that point throws `InvalidStateError: The HTMLMediaElement.error
 * attribute is not null`. `updateSourceBuffer`'s chain is built to survive a rejection, so that
 * repeated forever, and `flushPending` swallows four attempts and rethrows the fifth. What reached
 * the viewer was the FIFTH `InvalidStateError`, and the decode failure that actually killed playback
 * appeared nowhere at all. That cost a whole session of looking in the wrong place.
 *
 * `playback.ts` now listens for `error` on the element, forwards `videoElement.error`, and stops the
 * pump. This pins the behaviour that fix depends on: the event fires, and the reason is readable from
 * inside the handler.
 */
describe('a failed media element', () => {
  it('carries its reason, readable from its own error handler', async () => {
    const video = document.createElement('video')
    document.body.append(video)

    const seen: { code: number | undefined, message: string | undefined }[] = []
    video.addEventListener('error', () => {
      seen.push({ code: video.error?.code, message: video.error?.message })
    })

    // not decodable, so the element ends in the same terminal state a decode failure leaves behind
    video.src = 'data:video/mp4;base64,AAAAAA'
    video.load()

    await expect.poll(() => seen.length, { timeout: 5000 }).toBeGreaterThan(0)
    expect(video.error).not.toBeNull()
    // a number rather than a specific value: the code differs by failure, and the point is that the
    // engine has something real to forward instead of the append cascade that used to overwrite it
    expect(typeof seen[0]?.code).toBe('number')

    video.remove()
  })

  /**
   * The recovery hangs off this one predicate, so it is worth pinning on its own.
   *
   * `usePlayback` rebuilds the pipeline instead of showing an error only for THIS error class, and
   * the discriminator is a property rather than an `instanceof` so it survives crossing a bundle
   * boundary. A property is also exactly what a minifier is entitled to rename, so a build that
   * mangled it would silently turn the recovery back into a dead player with no test failing.
   */
  it('is the one error class the pipeline reports as recoverable', () => {
    const failure = new MediaElementError('the media element failed: whatever the decoder said', {
      cause: { code: 3 },
    })
    expect(isMediaElementError(failure)).toBe(true)
    expect(failure.cause).toEqual({ code: 3 })

    // nothing else may claim it: a read that gave up has to reach the viewer, not loop the rebuild
    expect(isMediaElementError(new Error('Reading the video file failed'))).toBe(false)
    expect(isMediaElementError('the media element failed')).toBe(false)
    expect(isMediaElementError(null)).toBe(false)
    expect(isMediaElementError(undefined)).toBe(false)
  })

  const play = async () => {
    const bytes = await (await fetch('/step-tone.mkv')).arrayBuffer()
    const video = document.createElement('video')
    const subtitles = document.createElement('div')
    document.body.append(video, subtitles)
    const told: string[] = []
    const controller = await startPlayback({
      ...playerAssets, videoElement: video, subtitleContainer: subtitles, length: bytes.byteLength, bufferSize: 16 << 10,
      read: async (offset, size) => bytes.slice(offset, offset + size),
      onError: (error) => told.push(String(error)),
      onRecovered: () => told.push('recovered'),
    })
    onTestFinished(() => {
      controller.destroy()
      video.remove()
      subtitles.remove()
    })
    return { video, told }
  }

  it('stays failed when the piece of film that was on its way to it arrives', async () => {
    const { video, told } = await play()
    const { appendBuffer } = SourceBuffer.prototype
    video.addEventListener('seeking', () => {
      vi.spyOn(SourceBuffer.prototype, 'appendBuffer').mockImplementationOnce(function (this: SourceBuffer, piece) {
        // the one failure that is final at once
        Object.defineProperty(video, 'error', { value: { message: 'OnMediaSinkAudioError' } })
        video.dispatchEvent(new Event('error'))
        appendBuffer.call(this, piece)
      })
    }, { once: true })
    video.currentTime = 40
    await expect.poll(() => video.buffered.length && video.buffered.end(video.buffered.length - 1)).toBeGreaterThan(40)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(told).toEqual(['Error: Playback failed'])
  })

  // as WebKit 26.5, which takes the source buffer away before it says so
  it('is told alone, without what the element refuses before it tells of it', async () => {
    const { video, told } = await play()
    video.addEventListener('seeking', () => {
      Object.defineProperty(video, 'error', { value: { message: 'Media failed to decode' } })
      vi.spyOn(SourceBuffer.prototype, 'buffered', 'get').mockImplementation(() => { throw new DOMException('The object is in an invalid state.', 'InvalidStateError') })
      setTimeout(() => video.dispatchEvent(new Event('error')), 500)
    }, { once: true })
    video.currentTime = 40
    await expect.poll(() => told).toEqual(['MediaElementError: the media element failed: Media failed to decode'])
  })
})
