import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { server, userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import { playerAssets } from '../../../src/asset-urls'
import MediaPlayer from '../../../src/lib/react/video-player'
import { photograph } from './picture.fixture'

// the others play a film in silence by themselves
const inFirefox = it.runIf(server.browser === 'firefox')

const added: Element[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const element of added.splice(0)) element.remove()
})
// or it may not play aloud, and what is muted asks for no sound output
beforeEach(() => userEvent.click(document.body))

/** Plays a film that the player decodes, in one that is higher than the film. */
const play = async (name: string) => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 320px; height: 480px;'
  document.body.append(container)
  added.push(container)
  let starts = 0
  container.addEventListener('loadstart', () => { starts++ }, true)
  const told: unknown[] = []
  const player = async (film: string) => {
    const bytes = await (await fetch('/' + film)).arrayBuffer()
    return <MediaPlayer
      {...playerAssets} size={bytes.byteLength} read={async (offset, size) => bytes.slice(offset, offset + size)}
      videoDecode="software" autoplay ambientMode onPlaybackError={(error) => told.push(error)}
    />
  }
  const screen = await render(await player(name), { container })
  const video = container.querySelector('video')!
  return {
    container, video, told,
    starts: () => starts,
    picture: () => Number(container.querySelector<HTMLCanvasElement>('[data-software-video]')?.dataset.ptsMs) / 1000,
    next: async (film: string) => screen.rerender(await player(film)),
  }
}

// first, since from the others on the player knows that there is none
inFirefox('stops with a message when a film cannot be played with no sound output and the browser does not say why', async () => {
  vi.spyOn(MediaError.prototype, 'message', 'get').mockReturnValue('')
  // it waits up to a second before most of its tries
  const { setTimeout } = window
  vi.spyOn(window, 'setTimeout').mockImplementation(((act: () => void, ms = 0) => setTimeout(act, ms / 10)) as typeof setTimeout)
  const { told } = await play('software-mpeg4.mkv')
  await expect.poll(() => told.map(String), { timeout: 80_000 }).toEqual(['Error: Playback failed'])
}, 100_000)

inFirefox('plays a film to its end with no sound output, and the next one from its first start', async () => {
  const { container, video, starts, picture, next } = await play('software-mpeg4.mkv')
  await expect.poll(() => video.currentTime).toBeGreaterThan(1)
  video.currentTime = 0.5
  video.playbackRate = 2
  await expect.poll(() => video.ended).toBe(true)
  await expect.poll(picture).toBeGreaterThan(3.9)
  expect(starts()).toBeLessThan(3)

  const before = starts()
  // one without sound
  await next('software-silent.mkv')
  await expect.poll(starts).toBe(before + 1)
  await expect.poll(() => video.ended).toBe(true)
  await expect.poll(picture).toBeGreaterThan(3.9)
  expect(starts()).toBe(before + 1)
  expect(container.querySelector('button.errors')).toBeNull()
})

inFirefox('plays on with no sound output after a jump back to shortly before the last one', async () => {
  const { video } = await play('step-tone.mkv')
  await expect.poll(() => video.currentTime).toBeGreaterThan(0.5)
  video.currentTime = 58
  await expect.poll(() => video.buffered.length && video.buffered.end(video.buffered.length - 1)).toBeGreaterThan(59.9)
  video.currentTime = 57.5
  await expect.poll(() => video.ended).toBe(true)
})

inFirefox('steps a film on by a frame with no sound output, and shows nothing beside its picture', async () => {
  const { container, video } = await play('software-mpeg4.mkv')
  await expect.poll(() => video.currentTime).toBeGreaterThan(1.6)
  video.pause()
  await expect.poll(async () => (await photograph(container)).at(160, 140)).toBe('lime')
  const time = video.currentTime
  await userEvent.keyboard('>')
  await expect.poll(() => video.currentTime).not.toBe(time)
  expect(video.currentTime).toBeGreaterThan(time)
})

inFirefox('stops with a message when a film fails for want of a sound output once more', async () => {
  const { video, told, starts } = await play('step-tone.mkv')
  let last = 0
  // each start gets a little further, as a real one did
  video.addEventListener('timeupdate', () => {
    if (video.currentTime < last + 0.6) return
    last = video.currentTime
    Object.defineProperty(video, 'error', { configurable: true, value: { message: 'OnMediaSinkAudioError' } })
    video.dispatchEvent(new Event('error'))
    Reflect.deleteProperty(video, 'error')
  })
  await expect.poll(() => told.map(String)).toEqual(['Error: Playback failed'])
  expect(starts()).toBeLessThan(4)
})
