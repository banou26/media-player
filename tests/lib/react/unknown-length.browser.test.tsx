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
