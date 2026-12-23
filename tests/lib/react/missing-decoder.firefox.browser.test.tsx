import { afterEach, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { usePlayer } from '../../../src/lib/react/player'
import { playerAssets } from '../../../src/asset-urls'

/** The one missing file that Vite's server says is missing. For any other it gives the page. */
const MISSING = '/favicon.ico'

const added: Element[] = []
afterEach(() => {
  vi.unstubAllGlobals()
  for (const element of added.splice(0)) element.remove()
})

const open = async (decoder: string) => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 640px; height: 360px;'
  document.body.append(container)
  added.push(container)
  const bytes = await (await fetch('/step-tone.mkv')).arrayBuffer()
  const previews = { count: 0 }
  const Previews = () => {
    previews.count = usePlayer((state) => state.thumbnails).filter(({ url }) => url).length
    return null
  }
  const player = (libavWorkerUrl: string, answered = Promise.resolve()) => (
    <MediaPlayer
      {...playerAssets} libavWorkerUrl={libavWorkerUrl} size={bytes.byteLength} autoplay normalizeVolume={false}
      read={async (offset, size) => { await answered; return bytes.slice(offset, offset + size) }}
    >
      <Previews />
    </MediaPlayer>
  )
  const { rerender } = await render(player(decoder), { container })
  const video = container.querySelector('video')!
  video.muted = true
  return {
    previews,
    again: (libavWorkerUrl: string, answered: Promise<void>) => rerender(player(libavWorkerUrl, answered)),
    plays: () => expect.poll(() => video.currentTime, { timeout: 30_000 }).toBeGreaterThan(1),
    message: () => container.querySelector('[role=alert]')?.textContent,
    /** Whether the ring turns that stands for a wait. */
    waits: () => container.getAnimations({ subtree: true }).some(({ effect }) => effect?.getTiming().iterations === Infinity),
  }
}

it('says that it failed when its decoder cannot be loaded, and plays the film once it can', async () => {
  expect((await fetch(MISSING)).status).toBe(404)
  const { message, waits, again, plays } = await open(MISSING)
  await expect.poll(message).toBe('Playback failed')
  expect(waits()).toBe(false)
  const { promise: answered, resolve: answer } = Promise.withResolvers<void>()
  await again(playerAssets.libavWorkerUrl, answered)
  await expect.poll(waits).toBe(true)
  answer()
  await plays()
  expect([message(), waits()]).toEqual([undefined, false])
}, 60_000)

it('plays a film while the decoder for its previews cannot be loaded, and shows them once it can', async () => {
  let decoders = 0
  vi.stubGlobal('Worker', new Proxy(Worker, {
    construct(Target, [url, options]: ConstructorParameters<typeof Worker>) {
      // the film's own comes first
      const missing = url === playerAssets.libavWorkerUrl && ++decoders === 2
      return new Target(missing ? MISSING : url, options)
    },
  }))
  const { plays, message, previews } = await open(playerAssets.libavWorkerUrl)
  await plays()
  await expect.poll(() => previews.count, { timeout: 30_000 }).toBeGreaterThan(0)
  expect([message(), decoders]).toEqual([undefined, 3])
}, 60_000)
