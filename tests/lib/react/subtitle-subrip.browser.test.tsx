import type { PlayerSettings } from '../../../src/lib/react/settings'

import { describe, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { ink, readSurface } from './subtitle-surface.fixture'
import { playerAssets } from '../../../src/asset-urls'

/**
 * A SubRip track in matroska is drawn at its cue's time.
 *
 * libav-wasm hands the player ASS only, so a SubRip track has to be converted on the way. A track
 * that arrives with no `[Events]` format is dropped, and its line never shows.
 *
 * It plays into the line rather than seeking there, so that it comes with the film. After a seek the
 * worker of the previews hands over a line that started before the seek's keyframe.
 */
const FIXTURE = '/subtitle-subrip.mkv'
const BOX = { width: 1920, height: 1080 }

const sized = () => {
  const container = document.createElement('div')
  container.style.cssText = `width: ${BOX.width}px; height: ${BOX.height}px;`
  document.body.append(container)
  return { container }
}

const httpSource = async () => {
  // the dev server answers a missing file with its page, ok and with no length
  const head = await fetch(FIXTURE, { method: 'HEAD' })
  const size = Number(head.headers.get('content-length'))
  expect(size, 'run `node scripts/fixture.mjs` to generate the test media').toBeGreaterThan(0)
  return {
    size,
    read: async (offset: number, length: number) => {
      const end = Math.min(offset + length, size) - 1
      if (end < offset) return new ArrayBuffer(0)
      const res = await fetch(FIXTURE, { headers: { range: `bytes=${offset}-${end}` } })
      return res.arrayBuffer()
    },
  }
}

/** The film with another line, as long as its own in bytes, so that nothing else in the file moves. */
const withLine = async (text: string) => {
  const film = new Uint8Array(await (await fetch(FIXTURE)).arrayBuffer())
  const [own, line] = ['HHHHHHHH', text].map((words) => new TextEncoder().encode(words)) as [Uint8Array, Uint8Array]
  expect(line.length).toBe(own.length)
  film.set(line, film.findIndex((_, at) => own.every((byte, index) => film[at + index] === byte)))
  return { size: film.length, read: async (offset: number, length: number) => film.buffer.slice(offset, offset + length) }
}

const inkOf = (root: ParentNode) => {
  const surface = root.querySelector('canvas')
  const read = surface && readSurface(surface)
  return read ? ink(read) : null
}

/** Plays into the line, which runs from 1 s to 3 s. */
const openAtLine = async (source: Awaited<ReturnType<typeof httpSource>>) => {
  const screen = await render(<MediaPlayer {...source} {...playerAssets} title="SubRip" />, sized())
  const video = await vi.waitFor(() => {
    const element = screen.container.querySelector('video')
    if (!element?.duration) throw new Error('the file never opened')
    return element
  }, { timeout: 60_000 })
  video.muted = true
  await video.play()
  await expect.poll(() => video.currentTime, { timeout: 30_000 }).toBeGreaterThanOrEqual(1.5)
  video.pause()
  return { screen, video }
}

describe('a SubRip track', () => {
  it('draws its line inside the cue and takes it off after the cue end', async () => {
    const { screen, video } = await openAtLine(await httpSource())
    await expect.poll(() => inkOf(screen.container), { timeout: 15_000 }).not.toBeNull()

    video.currentTime = 4.5
    await expect.poll(() => inkOf(screen.container), { timeout: 15_000 }).toBeNull()
    expect(screen.container.querySelector('canvas'), 'the surface was removed rather than cleared').not.toBeNull()
  }, 120_000)

  it('is page text when it has letters the fonts of the renderer lack', async () => {
    const { screen } = await openAtLine(await withLine('가나!!'))
    await expect.poll(() => screen.container.querySelector('.subtitle-cues')?.textContent, { timeout: 15_000 }).toBe('가나!!')
    expect(getComputedStyle(screen.container.querySelector('canvas')!).display).toBe('none')
  }, 120_000)

  it('is page text while the viewer has a look of their own set for it', async () => {
    const source = await httpSource()
    const player = (settings: PlayerSettings) => <MediaPlayer {...source} {...playerAssets} settings={{ muted: true, ...settings }} autoplay />
    const { container, rerender } = await render(player({ subtitleSize: 2, subtitleBackground: 0 }), sized())
    const video = await vi.waitFor(() => container.querySelector('video')!, { timeout: 60_000 })
    await expect.poll(() => video.currentTime, { timeout: 60_000 }).toBeGreaterThanOrEqual(1.5)
    video.pause()
    const line = () => container.querySelector('.subtitle-cue-line')
    await expect.poll(() => line()?.textContent, { timeout: 15_000 }).toBe('HHHHHHHH')
    const { fontSize, backgroundColor } = getComputedStyle(line()!)
    expect([parseFloat(fontSize), backgroundColor]).toEqual([expect.closeTo(2 * 0.024 * BOX.width), 'rgba(0, 0, 0, 0)'])
    expect(container.querySelector('canvas'), 'a renderer was started for nothing').toBeNull()

    await rerender(player({}))
    await expect.poll(() => inkOf(container), { timeout: 15_000 }).not.toBeNull()
    expect(line()).toBeNull()

    await rerender(player({ subtitleSize: 2 }))
    await expect.poll(() => line()?.textContent, { timeout: 15_000 }).toBe('HHHHHHHH')
    await rerender(player({}))
    await expect.poll(line, { timeout: 15_000 }).toBeNull()
    await expect.poll(() => inkOf(container), { timeout: 15_000 }).not.toBeNull()
    expect(getComputedStyle(container.querySelector('canvas')!).display).not.toBe('none')
  }, 120_000)

  it('ends a Hebrew line on its left', async () => {
    const { screen } = await openAtLine(await withLine('לל____'))
    const sideOfTheUnderscores = () => {
      const surface = screen.container.querySelector('canvas')
      const read = surface && readSurface(surface)
      const box = read && ink(read)
      if (!box) return null
      // the first pixel from above is of a letter
      const letter = read.data.findIndex((value, index) => index % 4 === 3 && value > 16) / 4 % read.width
      return letter > (box.x1 + box.x2) / 2 ? 'left' : 'right'
    }
    await expect.poll(sideOfTheUnderscores, { timeout: 15_000 }).toBe('left')
  }, 120_000)
})
