import type { SourceState } from '../../../src/lib/react/source-feature'
import type { MediaPlayerLocalOptions } from '../../../src/lib/react/video-player'

import { afterEach, describe, expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import { playerAssets } from '../../../src/asset-urls'
import { usePlayer } from '../../../src/lib/react/player'
import MediaPlayer from '../../../src/lib/react/video-player'
import { inkBetween, readSurface } from './subtitle-surface.fixture'

/**
 * The film has a keyframe at 60 s and three lines: "Before" at the top from 59 to 64 s, "During" at the bottom from 61 to
 * 64 s and "After" there from 66 to 68 s.
 */
const FILM = '/subtitle-jump.mkv'

const containers: HTMLElement[] = []
afterEach(() => { for (const container of containers.splice(0)) container.remove() })

const open = async (options: Partial<MediaPlayerLocalOptions>, startAt?: number) => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 640px; height: 360px;'
  document.body.append(container)
  containers.push(container)
  let store!: SourceState & { buffered: [number, number][] }
  let started = startAt === undefined
  const Store = () => {
    store = usePlayer((state) => state) as typeof store
    if (store.ready && !started) {
      started = true
      queueMicrotask(() => store.requestSeek!(startAt!))
    }
    return null
  }
  const bytes = await (await fetch(FILM)).arrayBuffer()
  const read = async (offset: number, size: number) => bytes.slice(offset, offset + size)
  await render(
    <MediaPlayer {...playerAssets} size={bytes.byteLength} read={read} normalizeVolume={false} {...options}><Store /></MediaPlayer>,
    { container },
  )
  await expect.poll(() => store.ready && started, { timeout: 30_000 }).toBe(true)
  const video = container.querySelector('video')!

  const drawn = () => {
    const surface = container.querySelector('canvas')
    const read = surface && readSurface(surface)
    if (!read) return
    const middle = Math.floor(read.height / 2)
    return { top: inkBetween(read, 0, middle), bottom: inkBetween(read, middle, read.height) }
  }
  const jumpTo = async (time: number) => {
    store.requestSeek!(time)
    await expect.poll(() => !video.seeking && video.currentTime).toBeCloseTo(time, 1)
  }
  return {
    video, drawn, jumpTo,
    texts: () => store.subtitleCues().map(({ text }) => text),
    lines: () => [...container.querySelectorAll('.subtitle-cue-line')].map(({ textContent }) => textContent),
    loaded: () => store.buffered.at(-1)?.[1] ?? 0,
    previews: () => store.thumbnails.filter((preview) => preview.url).length,
    select: (track: number) => { void store.selectSubtitleTrack(track) },
  }
}

describe.each([['ASS', 'en'], ['SubRip', 'fr']])('a line in %s that began before the keyframe of a jump', (_, preferredSubtitleLanguage) => {
  /** What is drawn at 62 s and at 67 s where the player came past all of it on its way. */
  const asPlayed = async () => {
    const { drawn, jumpTo, loaded } = await open({ preferredSubtitleLanguage, thumbnailsEnabled: false })
    await jumpTo(55)
    await expect.poll(loaded).toBeGreaterThan(75)
    const at = async (time: number, top: boolean) => {
      await jumpTo(time)
      await expect.poll(() => { const { top, bottom } = drawn() ?? {}; return [!!top, !!bottom] }, { timeout: 15_000 }).toEqual([top, true])
      return drawn()
    }
    return [await at(62, true), await at(67, false)]
  }

  it('is drawn once, beside the lines that are read after it', async () => {
    const [during, after] = await asPlayed()
    const { video, drawn, jumpTo, texts } = await open({ preferredSubtitleLanguage })
    await jumpTo(62)
    await expect.poll(drawn, { timeout: 15_000 }).toEqual(during)
    await jumpTo(67)
    await expect.poll(drawn, { timeout: 15_000 }).toEqual(after)
    expect(texts()).toEqual(['Before', 'During', 'After'])

    // now it comes with the film too, which is read up to where the first jump began
    await jumpTo(55)
    await expect.poll(() => [video.buffered.length, Math.round(video.buffered.start(0))]).toEqual([1, 50])
    expect(texts()).toEqual(['Before', 'During', 'After'])
  })

  it('is drawn in a film that goes on from there', async () => {
    const [during] = await asPlayed()
    const { drawn } = await open({ preferredSubtitleLanguage }, 62)
    await expect.poll(drawn, { timeout: 15_000 }).toEqual(during)
  })

  it('is there as text of the page', async () => {
    const { jumpTo, lines } = await open({ preferredSubtitleLanguage, settings: { simpleSubtitles: true } })
    await jumpTo(62)
    await expect.poll(lines).toEqual(['Before', 'During'])
    await jumpTo(67)
    await expect.poll(lines).toEqual(['After'])
  })
})

it('goes along where the browser shows the video alone, also when it is read last', async () => {
  const { video, jumpTo, loaded, previews, select } = await open({ preferredSubtitleLanguage: null })
  Object.defineProperty(video, 'webkitDisplayingFullscreen', { value: true })
  video.dispatchEvent(new Event('webkitbeginfullscreen'))
  await jumpTo(62)
  // so that neither the film nor a preview renews the page after the lines were read
  await expect.poll(() => loaded() > 89 && previews(), { timeout: 30_000 }).toBe(9)
  select(3)
  const shown = () => ([...video.textTracks[0]?.cues ?? []] as VTTCue[]).map(({ startTime, endTime, text }) => [startTime, endTime, text])
  await expect.poll(shown).toEqual([[59, 64, 'Before'], [61, 64, 'During'], [66, 68, 'After']])
})
