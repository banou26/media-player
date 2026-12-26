import type { Packet } from '../engine/matroska.fixture'

import { expect } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'
import { openFilm } from '../engine/matroska.fixture'

export const PICTURE = 1
export const SOUND = 2

const garble = (bytes: Uint8Array, from: number, size: number) => {
  for (let i = 0; i < size; i++) bytes[from + i] = i * 73 + 19
}
export const garbleData = (bytes: Uint8Array, { data, size }: Packet) => garble(bytes, data + (size >> 1), Math.min(400, size >> 1))
/** A decoder can get over damage in the middle of a picture without a word, but not over this. */
export const garbleStart = (bytes: Uint8Array, { data }: Packet) => garble(bytes, data + 5, 30)
/** A picture begins with its length in four bytes. Chrome refuses the piece with a wrong one as soon as it is loaded, Firefox fails there. */
export const garbleLength = (bytes: Uint8Array, { data }: Packet) => garble(bytes, data, 4)

// each start of a film takes seconds beside the other tests on GitHub's runner, and these start one several times
export const wait = { timeout: 60_000, interval: 50 }

/** Plays a film from `start` on and with the damage done to it, one of 60 s with a keyframe every second. A read takes `delay` ms. */
export const play = async (
  start: number, damage: (bytes: Uint8Array, at: (track: number, time: number, key?: boolean) => Packet, packets: Packet[]) => void,
  { name = 'step-tone.mkv', delay = 0, videoDecode = 'auto' }: { name?: string, delay?: number, videoDecode?: 'auto' | 'software' } = {},
) => {
  const { bytes, packets } = await openFilm(name)
  const reads: number[] = []
  damage(bytes, (track, time, key = true) => packets.find((packet) => packet.track === track && packet.time >= time && packet.key === key)!, packets)
  const container = document.createElement('div')
  container.style.cssText = 'width: 640px; height: 360px;'
  document.body.append(container)
  await render(
    <MediaPlayer
      {...playerAssets}
      size={bytes.byteLength}
      read={async (offset, size) => {
        reads.push(offset)
        await new Promise((resolve) => setTimeout(resolve, delay))
        return bytes.slice(offset, offset + size).buffer
      }}
      bufferSize={16_384}
      videoDecode={videoDecode}
      autoplay
      thumbnailsEnabled={false}
    />,
    { container },
  )
  const video = container.querySelector('video')!
  video.muted = true
  const message = () => container.querySelector('[role=alert]')?.textContent
  await expect.poll(() => message() ?? video.readyState > HTMLMediaElement.HAVE_CURRENT_DATA, wait).toBeTruthy()
  if (start) video.currentTime = start
  return {
    container, video, reads, message,
    slowDown: (ms: number) => { delay = ms },
  }
}
