import { useState } from 'react'
import { userEvent } from 'vite-plus/test/browser'
import { expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'

/**
 * Firefox keeps a picture in picture button of its own over a video of 45 seconds or more, at the right past the middle
 * of its height. A press there never reaches the page, unless what lies over the video is opaque (Firefox 159, 2026-12-22).
 */
const chapters = Array.from({ length: 8 }, (_, index) => ({ start: index * 7 + 1, end: index * 7 + 8, title: `Scene ${index + 1}` }))

const App = () => {
  const [media, setMedia] = useState<HTMLVideoElement | null>(null)
  return (
    <MediaPlayer media={media} chapters={chapters}>
      <video ref={setMedia} src='/normalizer-aac.mp4' muted playsInline />
    </MediaPlayer>
  )
}

it('every row of a tall menu takes its own press, over the browser\'s picture in picture button too', async () => {
  const container = document.createElement('div')
  container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 960px; height: 540px;'
  document.body.append(container)
  const { unmount } = await render(<App />, { container })
  const video = container.querySelector('video')!
  await expect.poll(() => video.duration, { timeout: 15_000 }).toBeGreaterThan(45)
  const row = (name: string) => [...container.querySelectorAll<HTMLElement>('.popover > div')].find((element) => element.textContent!.startsWith(name))!
  await userEvent.click(container.querySelector('button.settings')!)
  row('Chapters').click()
  await expect.poll(() => !!row('Scene 8')).toBe(true)
  for (const { start, title } of chapters) {
    await userEvent.click(row(title))
    await expect.poll(() => video.currentTime, { message: title }).toBeCloseTo(start, 1)
  }
  await unmount()
  container.remove()
}, 60_000)
