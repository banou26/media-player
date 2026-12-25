import type { MediaPlayerLocalOptions } from '../../../src/lib/react/video-player'
import type { PlayerStore } from '../../../src/lib/react/player'

import { afterEach, expect, it } from 'vite-plus/test'
import { server } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import { playerAssets } from '../../../src/asset-urls'
import { jumpTo, usePlayer } from '../../../src/lib/react/player'
import MediaPlayer from '../../../src/lib/react/video-player'
import { createFakeRemoteMedia } from './remote-media.fixture'

// what is the player's own doing, whatever the browser, is looked at once
const inChromium = it.skipIf(server.browser === 'firefox')

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()!() })

const patience = { timeout: 30_000 }
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const stage = () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 640px; height: 360px;'
  document.body.append(container)
  cleanups.push(() => container.remove())
  return container
}

/** Notes at each frame whether there is a ring, and whether it can be seen. */
const watchRing = (container: Element) => {
  const frames: { at: number, ring: 'none' | 'hidden' | 'seen' }[] = []
  let next = 0
  const look = () => {
    const ring = [...container.querySelectorAll('div')].find((one) => getComputedStyle(one, '::after').animationName !== 'none')
    frames.push({ at: performance.now(), ring: ring ? getComputedStyle(ring).opacity === '0' ? 'hidden' : 'seen' : 'none' })
    next = requestAnimationFrame(look)
  }
  look()
  cleanups.push(() => cancelAnimationFrame(next))
  return {
    now: () => frames.at(-1)!.ring,
    /** What was there since a moment, up to another one. */
    since: (from: number, to = Infinity) => new Set(frames.filter(({ at }) => at >= from && at < to).map(({ ring }) => ring)),
    firstSeen: (from: number) => frames.find(({ at, ring }) => at >= from && ring === 'seen')?.at,
  }
}

/** Plays a film from a source that can be slow, and that can stop answering. */
const play = async (file: string, readMs = 0, options: Partial<MediaPlayerLocalOptions> = {}) => {
  const bytes = await (await fetch(file)).arrayBuffer()
  const source = { stopped: false }
  cleanups.push(() => { source.stopped = false })
  const container = stage()
  const ring = watchRing(container)
  let player!: PlayerStore
  const Store = () => {
    player = usePlayer()
    return null
  }
  const read = async (offset: number, size: number) => {
    await sleep(readMs)
    while (source.stopped) await sleep(20)
    return bytes.slice(offset, offset + size)
  }
  await render(
    <MediaPlayer
      {...playerAssets} size={bytes.byteLength} read={read} bufferSize={16_384} autoplay thumbnailsEnabled={false} normalizeVolume={false}
      {...options as object}
    ><Store /></MediaPlayer>,
    { container },
  )
  const video = container.querySelector('video')!
  video.muted = true
  const reaches = (time: number) => expect.poll(() => video.currentTime, patience).toBeGreaterThan(time)
  const jump = async (time: number) => {
    jumpTo(player, time)
    await expect.poll(() => player.state.seekingTo, patience).toBeUndefined()
    expect(video.currentTime).toBeGreaterThanOrEqual(time - 0.1)
  }
  return { source, video, ring, player, reaches, jump }
}

it('is there from the opening of a slow film to its first picture, and at once at a jump to what is not loaded', async () => {
  const { source, video, ring, player, reaches } = await play('/step-tone.mkv', 250)
  await new Promise((resolve) => video.addEventListener('loadeddata', resolve, { once: true }))
  expect(ring.since(ring.firstSeen(0)!, performance.now())).toEqual(new Set(['seen']))
  await reaches(0.2)
  await expect.poll(ring.now).toBe('none')

  source.stopped = true
  const from = performance.now()
  jumpTo(player, 50)
  await expect.poll(() => ring.firstSeen(from), patience).toBeTruthy()
  await sleep(1_000)
  expect(ring.since(ring.firstSeen(from)!)).toEqual(new Set(['seen']))
  expect(ring.since(from), 'it did not come at once').not.toContain('hidden')
  source.stopped = false
  await reaches(50.2)
  await expect.poll(ring.now).toBe('none')
})

it('comes half a second after a film has run out of data, and goes with a pause and once there is more', async () => {
  const { source, video, ring, reaches } = await play('/step-tone.mkv')
  await reaches(0.2)
  source.stopped = true
  const ranOut = await new Promise<number>((resolve) => {
    video.addEventListener('waiting', () => resolve(performance.now()), { once: true })
  })
  await expect.poll(ring.now, patience).toBe('seen')
  expect(ring.firstSeen(ranOut)! - ranOut).toBeGreaterThan(400)
  video.pause()
  await expect.poll(ring.now).toBe('none')
  void video.play()
  await expect.poll(ring.now).toBe('seen')
  const { currentTime } = video
  source.stopped = false
  await reaches(currentTime + 0.5)
  expect(ring.now()).toBe('none')
})

it('does not flash at a jump inside what is loaded, nor while the sound track changes', async () => {
  const { video, ring, player, reaches, jump } = await play('/languages.mkv')
  await expect.poll(() => video.buffered.length && video.buffered.end(0), patience).toBeGreaterThan(5)
  const from = performance.now()
  for (const time of [4, 1, 2.5]) await jump(time)
  expect(ring.since(from)).not.toContain('seen')

  const { selectedAudioTrack, audioTracks, selectAudioTrack } = player.state
  const changed = performance.now()
  void selectAudioTrack(audioTracks.find(({ id }) => id !== selectedAudioTrack)!.id)
  await expect.poll(() => player.state.ready, patience).toBe(false)
  await reaches(3)
  // Safari takes longer than half a second
  expect(ring.since(changed, changed + 400)).not.toContain('seen')
})

inChromium('comes while the pictures of a silent film that the player draws are late, of which the element does not know', async () => {
  const { source, video, ring, reaches } = await play('/stall-source.mp4', 30, { videoDecode: 'software', bufferSize: 512 })
  await reaches(0.2)
  source.stopped = true
  await expect.poll(ring.now, patience).toBe('seen')
  expect(video.readyState).toBeGreaterThan(HTMLMediaElement.HAVE_CURRENT_DATA)
  source.stopped = false
  await expect.poll(ring.now, patience).toBe('none')
  expect(video.paused, 'only the end of the film took the ring away').toBe(false)
})

inChromium('comes at once when a media goes to a place that is not loaded, though Safari says that it could play', async () => {
  const container = stage()
  const ring = watchRing(container)
  const media = createFakeRemoteMedia()
  await render(<MediaPlayer media={media} />, { container })
  await media.play()
  Object.assign(media, { currentTime: 60, seeking: true, buffered: { length: 1, start: () => 0, end: () => 10 } })
  const from = performance.now()
  media.dispatchEvent(new Event('seeking'))
  await expect.poll(ring.now).toBe('seen')
  expect(ring.since(from)).not.toContain('hidden')
  media.seeking = false
  media.dispatchEvent(new Event('seeked'))
  await expect.poll(ring.now).toBe('none')
})
