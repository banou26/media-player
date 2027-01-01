import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { cornersVideo, FILE, photoOf } from './picture.fixture'

const added: HTMLElement[] = []
afterEach(() => {
  while (added.length) added.pop()!.remove()
})

describe('snapshot UI and shortcuts', () => {
  it('captures screenshots from the Picture menu and x / Shift+X keys with toast feedback', async () => {
    const { video, stop } = await cornersVideo(160, 90, FILE)
    const container = document.createElement('div')
    container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 640px; height: 360px;'
    document.body.append(container)
    added.push(container)

    const onSnapshot = vi.fn<(blob: Blob, filename: string) => void>()
    try {
      const { container: root } = await render(
        <MediaPlayer
          media={video}
          title='Snapshot Test'
          onSnapshot={onSnapshot}
          externalSubtitles={[{ id: 'en', language: 'en', label: 'English', format: 'srt', content: '1\n00:00:00,000 --> 00:05:00,000\nHELLO\n' }]}
        >
          <div style={{ height: '100%' }} ref={(slot) => { slot?.replaceChildren(video) }} />
        </MediaPlayer>,
        { container },
      )
      await expect.poll(() => !!root.querySelector('button.settings')).toBe(true)

      root.querySelector<HTMLElement>('button.settings')!.click()
      const row = (text: string) => [...root.querySelectorAll<HTMLElement>('.popover > div')].find((el) => el.textContent?.startsWith(text))
      await expect.poll(() => row('Picture')).toBeTruthy()
      row('Picture')!.click()
      await expect.poll(() => row('Save screenshot')).toBeTruthy()
      row('Save screenshot')!.click()

      await expect.poll(() => onSnapshot.mock.calls.length).toBe(1)
      const [blob, filename] = onSnapshot.mock.calls[0]!
      expect(blob.type).toBe('image/png')
      expect(filename).toMatch(/^Snapshot Test - \d{2}-\d{2}-\d{2}\.png$/)
      const bitmap = await createImageBitmap(blob)
      const photo = photoOf(bitmap, bitmap.width, bitmap.height)
      expect([photo.width, photo.height]).toEqual([160, 90])
      await expect.poll(() => root.querySelector('.status-toast')?.textContent).toBe('Screenshot saved')

      // Shift+X captures without subtitles even when a subtitle track is selected.
      await userEvent.keyboard('{Shift>}x{/Shift}')
      await expect.poll(() => onSnapshot.mock.calls.length).toBe(2)

      // Plain x captures cleanly through the shortcut handler too.
      await userEvent.keyboard('x')
      await expect.poll(() => onSnapshot.mock.calls.length).toBe(3)
    } finally {
      stop()
    }
  })
})
