import { expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import { playerAssets } from '../../../src/asset-urls'
import MediaPlayer from '../../../src/lib/react/video-player'
import { usePlayer } from '../../../src/lib/react/player'
import { mediaPlayer } from '../../../src/lib/remote/index'

it('drives a silent software video through video.js and the remote transport with simple cues and ambient enabled', async () => {
  const bytes = await (await fetch('/software-silent.mkv')).arrayBuffer()
  const container = document.createElement('div')
  container.style.cssText = 'width:640px;height:480px'
  document.body.append(container)
  const { port1, port2 } = new MessageChannel()
  let simple: ((enabled: boolean) => void) | undefined
  const Controls = () => {
    simple = usePlayer(state => state.subtitleSettings?.setSimpleMode)
    return null
  }
  const screen = await render(
    <MediaPlayer {...playerAssets} read={async (offset, size) => bytes.slice(offset, offset + size)}
      size={bytes.byteLength} videoDecode="software" expose={{ transport: port1 }} ambientMode
      thumbnailsEnabled={false} title="Silent">
      <Controls />
    </MediaPlayer>,
    { container },
  )
  const remote = mediaPlayer(port2)
  try {
    const video = container.querySelector('video')!
    video.muted = true
    await remote.ready
    await expect.poll(() => remote.videoWidth, { timeout: 5000 }).toBe(427)
    expect(remote.videoHeight).toBe(240)
    expect(video.videoWidth).toBe(0)
    simple!(true)
    await remote.play()
    await expect.poll(() => remote.currentTime, { timeout: 5000 }).toBeGreaterThan(0.1)
    remote.pause()
    await expect.poll(() => remote.paused).toBe(true)
    expect(container.querySelector('[data-ambient-glow]')?.getAttribute('data-active')).toBe('true')
    await expect.poll(() => container.querySelector('.subtitle-cues-box')?.textContent).toContain('software subtitle')
    remote.currentTime = 2.25
    const canvas = container.querySelector<HTMLCanvasElement>('.video > [data-software-video]')!
    await expect.poll(() => Number(canvas.dataset.ptsMs), { timeout: 5000 }).toBeGreaterThanOrEqual(2250)
    remote.playbackRate = 2
    await remote.play()
    await expect.poll(() => remote.ended, { timeout: 5000 }).toBe(true)
    expect(video.playbackRate).toBe(2)
  } finally {
    remote.destroy()
    await screen.unmount()
    container.remove()
  }
}, 20000)
