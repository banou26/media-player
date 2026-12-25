import { expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import { inputToRemuxerInput } from '../../../src/lib'
import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'

it('shows a recording that names no length as the film it is', async () => {
  const bytes = new Uint8Array(await (await fetch('/step-tone.mkv')).arrayBuffer())
  // Matroska's Duration, as an element without meaning
  const at = bytes.findIndex((byte, index) => byte === 0x44 && bytes[index + 1] === 0x89 && bytes[index + 2] === 0x88)
  bytes.set([0xec, 0x89], at)
  const source = await inputToRemuxerInput({ blob: new Blob([bytes]) })
  const { container } = await render(<MediaPlayer {...playerAssets} read={source.read} size={source.length} bufferSize={16 << 10} />)
  const video = () => container.querySelector('video')!
  await expect.poll(() => video()?.buffered.length && video().buffered.end(0)).toBeGreaterThan(20)
  expect(Math.abs(video().duration - 60)).toBeLessThan(6)
  expect(container.querySelector('.go-live')).toBeNull()
  expect(container.querySelector('.time')!.textContent).toMatch(/^0:00 \/ (0:5|1:0)\d$/)
  video().currentTime = 45
  await expect.poll(() => video().readyState).toBeGreaterThan(2)
  expect(video().currentTime).toBe(45)
})

it('shows a raw film without sound as the film it is, and jumps to what is not loaded', async () => {
  const source = await inputToRemuxerInput({ blob: await (await fetch('/raw.264')).blob() })
  const { container } = await render(<MediaPlayer {...playerAssets} read={source.read} size={source.length} bufferSize={1 << 10} />)
  const video = () => container.querySelector('video')!
  // the first piece alone makes less than half of it likely
  await expect.poll(() => video()?.duration > 8 && video().duration < 30).toBe(true)
  expect(container.querySelector('[data-software-video]')).not.toBeNull()
  expect(video().buffered.end(video().buffered.length - 1)).toBeLessThan(4)
  video().currentTime = 8
  await expect.poll(() => video().readyState).toBeGreaterThan(2)
  expect(video().currentTime).toBe(8)
  // from here on it is known better
  await expect.poll(() => Math.abs(video().duration - 16)).toBeLessThan(3)
})
