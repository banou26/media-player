import type { Corners } from './picture.fixture'

import { afterEach, beforeAll, expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'
import { FILE, mirrored, mistakes, photograph, turned } from './picture.fixture'

/**
 * A Firefox with no picture in picture that a page can open has the subtitles burned into the picture, for the browser's
 * own. Either browser is made to look like one here.
 */
beforeAll(() => {
  Object.defineProperty(Document.prototype, 'pictureInPictureEnabled', { value: false })
  if (!('mozCaptureStream' in HTMLVideoElement.prototype)) Object.defineProperty(HTMLVideoElement.prototype, 'mozCaptureStream', { value: () => {} })
})

const added: Element[] = []
afterEach(() => { for (const element of added.splice(0)) element.remove() })

/** The controls and the hint to the browser's button are there, and stay out of the photos. */
const mount = async (options: object, file = '/picture-wide.mkv') => {
  const style = Object.assign(document.createElement('style'), { textContent: ':is(.control-bar, .tooltips, [role=status]) { opacity: 0 !important }' })
  const container = document.createElement('div')
  container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 600px; height: 400px'
  document.body.append(style, container)
  added.push(style, container)
  const blob = await (await fetch(file)).blob()
  const { container: root } = await render(
    <MediaPlayer
      {...playerAssets} {...options} thumbnailsEnabled={false} size={blob.size}
      read={(offset, size) => blob.slice(offset, offset + size).arrayBuffer()}
    />,
    { container },
  )
  await expect.poll(() => root.querySelector('video')?.readyState, { timeout: 30_000 }).toBeGreaterThanOrEqual(2)
  const press = async (label: string) => {
    const find = () => [...root.querySelectorAll<HTMLElement>('.popover > div')].find((row) => row.textContent?.startsWith(label))
    await expect.poll(find).toBeTruthy()
    find()!.click()
  }
  root.querySelector<HTMLElement>('button.settings')!.click()
  await press('Picture')
  const burnIn = async () => {
    const button = root.querySelector<HTMLButtonElement>('button.picture-in-picture')!
    await expect.poll(() => button.disabled, { timeout: 10_000 }).toBe(false)
    button.click()
    await expect.poll(() => root.querySelectorAll('video')[1]?.videoWidth, { timeout: 10_000 }).toBeGreaterThan(0)
  }
  const shows = (corners: Corners, shape: number, fill = false) =>
    expect.poll(async () => mistakes(await photograph(root), corners, shape, fill), { timeout: 10_000 }).toEqual([])
  return { root, press, burnIn, shows }
}

it('turns the picture and keeps a filter that something else has on the video', async () => {
  const { root, press, shows } = await mount({ preferredSubtitleLanguage: null })
  await shows(FILE, 16 / 9)
  const video = root.querySelector('video')!
  // red and blue change places
  video.insertAdjacentHTML('afterend', `<svg width="0" height="0" style="position:absolute"><filter id="swap" color-interpolation-filters="sRGB">
    <feColorMatrix values="0 0 1 0 0  0 1 0 0 0  1 0 0 0 0  0 0 0 1 0"/></filter></svg>`)
  video.style.filter = 'url("#swap")'
  const swapped: Corners = ['blue', 'lime', 'red', 'cyan']
  await shows(swapped, 16 / 9)
  await press('Rotate')
  await shows(turned(swapped), 9 / 16)
  await press('Mirror')
  await press('Fill the screen')
  await shows(mirrored(turned(swapped)), 9 / 16, true)
  await press('Reset')
  await shows(swapped, 16 / 9)
}, 60_000)

it.each([
  ['/picture-turned.mp4', 'auto'], ['/picture-turned.mp4', 'software'], ['/picture-turned.mkv', 'auto'], ['/picture-turned.mkv', 'software'],
] as const)('stands %s upright, as a phone filmed it, and turns it on from there (%s decoding)', async (file, videoDecode) => {
  const { press, shows } = await mount({ videoDecode }, file)
  await shows(FILE, 9 / 16)
  await press('Rotate')
  await shows(turned(FILE), 16 / 9)
}, 60_000)

it.each(['auto', 'software'] as const)('burns in a picture that is turned once, and goes on turning it (%s decoding)', async (videoDecode) => {
  const { press, burnIn, shows } = await mount({ preferredSubtitleLanguage: null, videoDecode })
  await press('Rotate')
  await shows(turned(FILE), 9 / 16)
  await burnIn()
  await shows(turned(FILE), 9 / 16)
  // the video is paused, and so is the composite over it
  await press('Mirror')
  await shows(mirrored(turned(FILE)), 9 / 16)
  await press('Fill the screen')
  await shows(mirrored(turned(FILE)), 9 / 16, true)
  await press('Reset')
  await shows(FILE, 16 / 9)
}, 60_000)

it('shows a change made while it is paused also where the burned in picture is slow to start', async () => {
  const { root, press, burnIn, shows } = await mount({ preferredSubtitleLanguage: null })
  await burnIn()
  await shows(FILE, 16 / 9)
  const burned = root.querySelectorAll('video')[1]!
  const play = burned.play.bind(burned)
  burned.play = () => new Promise((resolve) => setTimeout(resolve, 300)).then(play)
  await press('Rotate')
  await shows(turned(FILE), 9 / 16)
}, 60_000)

it('leaves the subtitles it burns in where the page had them', async () => {
  const { root, press, burnIn } = await mount({})
  /** The box around everything quite white, which is inside the letters and nowhere in the file. */
  const letters = async () => {
    const { data, width } = await photograph(root)
    const box = [Infinity, Infinity, -1, -1]
    for (let i = 0; i < data.length; i += 4) {
      if (Math.min(data[i]!, data[i + 1]!, data[i + 2]!) < 200) continue
      const [x, y] = [i / 4 % width, Math.floor(i / 4 / width)]
      box.splice(0, 4, Math.min(box[0]!, x), Math.min(box[1]!, y), Math.max(box[2]!, x), Math.max(box[3]!, y))
    }
    return box
  }
  await press('Rotate')
  await expect.poll(async () => (await letters())[2], { timeout: 20_000 }).toBeGreaterThan(300)
  const before = await letters()
  await burnIn()
  await expect.poll(async () => (await letters()).every((edge, i) => Math.abs(edge - before[i]!) <= 2), { timeout: 10_000 }).toBe(true)
  expect(getComputedStyle(root.querySelector('.subtitles')!).visibility).toBe('hidden')
}, 60_000)
