import type { SubtitleStream } from '../../../src/lib/engine'

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { playerAssets } from '../../../src/asset-urls'
import { createSubtitleRenderer } from '../../../src/lib/engine/subtitles'
import { ink, readSurface } from '../react/subtitle-surface.fixture'
import { trackHeader } from './subtitle-track.fixture'

const FORMAT = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text']
const HEADER = [
  '[Script Info]',
  'ScriptType: v4.00+',
  'PlayResX: 1280',
  'PlayResY: 720',
  '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Default,Liberation Sans,48,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,10,10,30,1',
  '',
  '[Events]',
  `Format: ${FORMAT.join(', ')}`,
].join('\r\n')

const header = trackHeader(HEADER)

const ASSETS = {
  workerUrl: playerAssets.jassubWorkerUrl,
  wasmUrl: playerAssets.jassubWasmUrl,
  wasmWorkerUrl: playerAssets.jassubWasmWorkerUrl,
  legacyWasmUrl: playerAssets.jassubLegacyWasmUrl,
  legacyWasmWorkerUrl: playerAssets.jassubLegacyWasmWorkerUrl,
  defaultFontUrl: playerAssets.defaultFontUrl,
}

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

/** Where the line is drawn a second into the film, in parts of its width and height. */
const drawnAtOneSecond = async (start: number, effect: string) => {
  const host = document.createElement('div')
  host.style.cssText = 'position:relative;width:640px;height:360px'
  const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, src: '/stall-source.mp4' })
  const container = document.createElement('div')
  host.append(video, container)
  document.body.append(host)
  cleanups.push(() => host.remove())
  await new Promise((resolve) => video.addEventListener('loadedmetadata', resolve, { once: true }))
  video.currentTime = 1
  await new Promise((resolve) => video.addEventListener('seeked', resolve, { once: true }))

  const renderer = createSubtitleRenderer({ ...ASSETS, video, container })
  cleanups.push(() => renderer.destroy())
  const content = `0,0,Default,,0,0,0,${effect},HHHH`
  renderer.pushFragments([header, { type: 'dialogue', streamIndex: 0, start, end: 4000, dialogueIndex: 0, layer: 0, content, fields: {} }])
  await expect.poll(() => {
    const surface = container.querySelector('canvas')
    const read = surface && readSurface(surface)
    return read && ink(read)
  }, { timeout: 30_000 }).not.toBeNull()
  const read = readSurface(container.querySelector('canvas')!)!
  const { x1, y2 } = ink(read)!
  return { left: x1 / read.width, bottom: y2 / read.height }
}

describe('the tracks inside the film', () => {
  it('come together, and the full one that the film marks as its default is on', () => {
    const onStreams = vi.fn<(streams: SubtitleStream[]) => void>()
    const [video, container] = [document.createElement('video'), document.createElement('div')]
    const renderer = createSubtitleRenderer({ ...ASSETS, video, container, simpleMode: true, onStreams })
    cleanups.push(() => renderer.destroy())
    renderer.pushFragments([
      trackHeader(HEADER, 4, { forced: true, default: true }),
      trackHeader(HEADER, 5),
      trackHeader(HEADER, 6, { default: true }),
    ])
    expect(renderer.getSelectedStream()).toBe(6)
    expect(onStreams.mock.calls.map(([streams]) => streams.map(({ streamIndex, flags }) => [streamIndex, flags.forced, flags.default])))
      .toEqual([[[4, true, true], [5, false, false], [6, false, true]]])
  })
})

describe('a line of a track inside the film', () => {
  // libass itself puts it there: from the right side, one of 1280 pixels in 5 ms
  it('runs across the picture when its effect is a banner', async () => {
    expect((await drawnAtOneSecond(0, 'Banner;5;0;50')).left).toBeCloseTo(1080 / 1280, 1)
  }, 60_000)

  it('is there from the start when it began before the first picture', async () => {
    expect((await drawnAtOneSecond(-2500, '')).bottom).toBeGreaterThan(0.8)
  }, 60_000)
})
