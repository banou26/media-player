/// <reference types="@vitest/browser-playwright" />
import { afterEach, expect, it } from 'vite-plus/test'
import { cdp } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import { startPlayback } from '../../../src/lib/engine'
import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'
import { compareBands, readSurface } from '../react/subtitle-surface.fixture'

/**
 * `public/film-fonts.mkv` shows the lines of `subtitle-cjk.mkv` for 20 s: its third and fourth quarter hold different kana. Without a face for them
 * each letter is the same box, so the two rows look alike. That face is in the film, in front of the pictures, and is most of the file.
 */
const FACE_BYTES = 2_360_752
const { cjkFontUrl: _, ...assets } = playerAssets

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

/**
 * The film. Its fonts are read once `readFont` is done. Each other read takes `ms`, and what is behind the first seconds waits for `rest`, but for
 * the index at the end.
 */
const film = async (readFont: () => Promise<void> | void, rest?: Promise<void>, ms = 0) => {
  const bytes = await (await fetch('/film-fonts.mkv')).arrayBuffer()
  const view = new Uint8Array(bytes)
  // the list of the film's parts names the attachments too, right behind the bytes 53 ab 84
  const from = view.findIndex((_, at) => [0x19, 0x41, 0xa4, 0x69].every((byte, i) => view[at + i] === byte) && view[at - 3] !== 0x53)
  return {
    size: bytes.byteLength,
    read: async (offset: number, size: number) => {
      if (offset >= from && offset < from + FACE_BYTES) await readFont()
      else if (ms) await new Promise((resolve) => setTimeout(resolve, ms))
      if (offset > from + FACE_BYTES + 50_000 && offset < bytes.byteLength - 10_000) await rest
      return bytes.slice(offset, offset + size)
    },
  }
}

const stage = () => {
  const host = document.createElement('div')
  host.style.cssText = 'position:relative;width:1920px;height:1080px'
  const video = Object.assign(document.createElement('video'), { muted: true })
  video.style.cssText = 'width:100%;height:100%'
  const lines = document.createElement('div')
  host.append(video, lines)
  document.body.append(host)
  cleanups.push(() => host.remove())
  const loaded = () => expect.poll(() => video.buffered.length && video.buffered.end(video.buffered.length - 1), { timeout: 20_000 }).toBeGreaterThan(29)
  const rows = () => {
    const canvas = lines.querySelector('canvas')
    const surface = canvas && readSurface(canvas)
    const { a, differing } = surface ? compareBands(surface, 2, 3) : {}
    return !a ? 'nothing' : differing! > 500 ? 'kana' : 'boxes'
  }
  return { video, lines, rows, loaded }
}

const play = async ({ video, lines }: ReturnType<typeof stage>, ...reader: Parameters<typeof film>) => {
  const { size, read } = await film(...reader)
  const controller = await startPlayback({
    ...assets, videoElement: video, subtitleContainer: lines, length: size, read, bufferSize: 16 << 10,
  })
  cleanups.push(() => controller.destroy())
  return controller
}

it('starts before the fonts of a film are read, and draws its lines with them once they are', async () => {
  const [there, rest] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const place = stage()
  const { video, rows } = place
  let reads = 0
  // slower than the pieces of a film follow each other
  const first = await play(place, async () => {
    reads++
    await there.promise
    if (reads === 1) throw new Error('offline')
  }, rest.promise, 150)
  // they do not take the line from a film that has little loaded
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  expect(video.readyState).toBeGreaterThan(1)
  expect(reads).toBe(0)
  rest.resolve()
  await expect.poll(rows, { timeout: 20_000 }).toBe('boxes')
  await expect.poll(() => reads).toBe(1)
  there.resolve()
  await expect.poll(rows, { timeout: 20_000 }).toBe('kana')

  // as with another sound track
  first.destroy()
  let again = 0
  await play(place, () => { again++ })
  await place.loaded()
  await expect.poll(rows).toBe('kana')
  expect(again).toBe(0)
}, 60_000)

it('reads the fonts of a film at once from a source that has time to spare', async () => {
  let reads = 0
  await play(stage(), () => { reads++ }, new Promise(() => {}))
  await expect.poll(() => reads).toBeGreaterThan(10)
}, 60_000)

it('leaves the fonts of a film alone while its subtitles are off', async () => {
  let reads = 0
  const place = stage()
  const controller = await play(place, () => { reads++ })
  controller.selectSubtitleStream(undefined)
  await place.loaded()
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(reads).toBe(0)
  controller.selectSubtitleStream(2)
  await expect.poll(place.rows, { timeout: 20_000 }).toBe('kana')
}, 60_000)

it('lets go of a player that is closed while the fonts of its film load', async () => {
  let reads = 0
  const { size, read } = await film(() => {
    reads++
    return new Promise<void>(() => {})
  })
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  cleanups.push(() => container.remove())
  const screen = await render(<MediaPlayer {...assets} size={size} read={read} bufferSize={16 << 10} />, { container })
  await expect.poll(() => reads, { timeout: 20_000 }).toBe(1)
  const video = new WeakRef(screen.container.querySelector('video')!)
  await screen.unmount()
  await expect.poll(async () => {
    await cdp().send('HeapProfiler.collectGarbage')
    return video.deref() === undefined
  }, { timeout: 15_000 }).toBe(true)
}, 60_000)
