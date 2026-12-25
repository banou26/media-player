import { afterEach, expect, it, vi } from 'vite-plus/test'

import { startPlayback } from '../../../src/lib/engine'
import { playerAssets } from '../../../src/asset-urls'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  vi.restoreAllMocks()
})

/** Opens the film anew on a slow line and jumps to a place in it that is not loaded yet. Returns where its pieces ended. */
const jump = async (bytes: ArrayBuffer, place: number) => {
  const ends: number[] = []
  const append = SourceBuffer.prototype.appendBuffer
  vi.spyOn(SourceBuffer.prototype, 'appendBuffer').mockImplementation(function (this: SourceBuffer, data) {
    if (this.buffered.length) ends.push(this.buffered.end(this.buffered.length - 1))
    append.call(this, data)
  })
  const video = document.createElement('video')
  video.muted = true
  const subtitles = document.createElement('div')
  document.body.append(video, subtitles)
  const controller = await startPlayback({
    ...playerAssets, videoElement: video, subtitleContainer: subtitles, length: bytes.byteLength, bufferSize: 16 << 10,
    read: async (offset, size) => {
      await new Promise(done => setTimeout(done, 20))
      return bytes.slice(offset, offset + size)
    },
  })
  cleanups.push(() => { controller.destroy(); video.remove(); subtitles.remove() })
  await video.play()
  video.currentTime = place
  await expect.poll(() => video.seeking, { timeout: 9_000, message: `a jump to ${place}` }).toBe(false)
  cleanups.pop()!()
  vi.restoreAllMocks()
  return ends
}

// Safari's engine took such a place for loaded before it was, and then never ended the jump. With B-frames a piece's picture mostly
// reaches so much further than its sound that there is something to show.
it('gets to a place right behind the end of a piece of the film', async () => {
  const film = await (await fetch('/no-b-frames.mkv')).arrayBuffer()
  const end = Math.max(...(await jump(film, 8)).filter(end => end < 8))
  await jump(film, end + 0.06)
}, 30_000)
