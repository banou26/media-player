import { describe, expect, it } from 'vite-plus/test'

import { pictures } from '../../../src/lib/engine/picture'
import { captureSnapshot, snapshotFilename } from '../../../src/lib/engine/snapshot'
import { cornersVideo, FILE, mirrored, mistakes, photoOf, turned } from '../react/picture.fixture'

const decodeBlob = async (blob: Blob) => {
  const bitmap = await createImageBitmap(blob)
  return photoOf(bitmap, bitmap.width, bitmap.height)
}

describe('snapshotFilename', () => {
  it('sanitizes titles and formats HH-MM-SS timestamps', () => {
    expect(snapshotFilename('My: Movie / Ep*1?', 3725)).toBe('My Movie Ep 1 - 01-02-05.png')
    expect(snapshotFilename(undefined, 0)).toBe('frame - 00-00-00.png')
    expect(snapshotFilename('   ', -5)).toBe('frame - 00-00-00.png')
  })
})

describe('captureSnapshot', () => {
  it('captures upright, rotated, and mirrored frames cleanly without subtitles', async () => {
    const { video, stop } = await cornersVideo(160, 90, FILE)
    try {
      const subLayer = document.createElement('div')
      subLayer.style.cssText = 'position: fixed; width: 160px; height: 90px;'
      const subCanvas = Object.assign(document.createElement('canvas'), { width: 160, height: 90 })
      const subCtx = subCanvas.getContext('2d')!
      subCtx.fillStyle = 'white'
      subCtx.fillRect(0, 0, 160, 90)
      subLayer.append(subCanvas)
      document.body.append(subLayer)

      // Clean capture omits subtitles.
      const clean = await decodeBlob(await captureSnapshot({ video, subtitleContainer: subLayer, includeSubtitles: false }))
      expect([clean.width, clean.height]).toEqual([160, 90])
      expect(mistakes(clean, FILE, 16 / 9)).toEqual([])

      // `pictures` stores mirror-first transforms (as `usePicture.toggleMirror` converts 90 <-> 270).
      pictures.set(video, { turn: 90, mirror: true, fill: false })
      const transformed = await decodeBlob(await captureSnapshot({ video, includeSubtitles: false }))
      expect([transformed.width, transformed.height]).toEqual([90, 160])
      expect(mistakes(transformed, turned(mirrored(FILE)), 9 / 16)).toEqual([])

      // Rotate 90 CW then mirror on screen corresponds to `{ turn: 270, mirror: true }`.
      pictures.set(video, { turn: 270, mirror: true, fill: false })
      const rotatedThenMirrored = await decodeBlob(await captureSnapshot({ video, includeSubtitles: false }))
      expect([rotatedThenMirrored.width, rotatedThenMirrored.height]).toEqual([90, 160])
      expect(mistakes(rotatedThenMirrored, mirrored(turned(FILE)), 9 / 16)).toEqual([])

      // Subtitle-included capture composites visible subtitle canvas pixels.
      pictures.delete(video)
      const withSubs = await decodeBlob(await captureSnapshot({ video, subtitleContainer: subLayer, includeSubtitles: true }))
      expect(withSubs.at(80, 45)).toBe('white')

      // Hidden/pending subtitle canvases are skipped.
      subCanvas.dataset.pending = 'true'
      const skippedPending = await decodeBlob(await captureSnapshot({ video, subtitleContainer: subLayer, includeSubtitles: true }))
      expect(mistakes(skippedPending, FILE, 16 / 9)).toEqual([])
      subLayer.remove()
    } finally {
      stop()
    }
  })

  it('prefers a visible video layer canvas over the raw video', async () => {
    const { video, stop } = await cornersVideo(160, 90, FILE)
    try {
      const layerCanvas = Object.assign(document.createElement('canvas'), { width: 160, height: 90, hidden: false })
      const ctx = layerCanvas.getContext('2d')!
      ctx.fillStyle = 'cyan'
      ctx.fillRect(0, 0, 160, 90)
      const shot = await decodeBlob(await captureSnapshot({ video, layerCanvas }))
      expect(shot.at(80, 45)).toBe('cyan')
    } finally {
      stop()
    }
  })
})
