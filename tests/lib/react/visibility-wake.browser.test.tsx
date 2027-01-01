import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { useVisibilityPlayback } from '../../../src/lib/react/hooks/use-visibility-playback'
import { useWakeLock } from '../../../src/lib/react/hooks/use-wake-lock'
import { usePlayer } from '../../../src/lib/react/player'
import { createFakeRemoteMedia } from './remote-media.fixture'

const containers: HTMLElement[] = []
afterEach(() => {
  while (containers.length) containers.pop()!.remove()
  vi.restoreAllMocks()
})

const box = () => {
  const container = document.createElement('div')
  container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 640px; height: 360px;'
  document.body.append(container)
  containers.push(container)
  return { container }
}

const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('visibility pause, auto-PiP, and Screen Wake Lock', () => {
  it('pauses when hidden and resumes when visible unless played manually or media changed', async () => {
    const media = createFakeRemoteMedia({ duration: 120 })
    await media.play()
    const screen = await render(<MediaPlayer media={media} pauseOnHidden />, box())
    await expect.poll(() => !!screen.container.querySelector('.video')).toBe(true)

    setHidden(true)
    expect(media.paused).toBe(true)

    setHidden(false)
    await expect.poll(() => media.paused).toBe(false)

    // Hide again, then user manually resumes before tab becomes visible -> no duplicate play on return.
    setHidden(true)
    expect(media.paused).toBe(true)
    await media.play()
    const callsBeforeVisible = media.calls.length
    setHidden(false)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(media.calls.slice(callsBeforeVisible)).not.toContain('play')

    // Hide again, swap media -> old media's flag must not auto-play the new paused media.
    setHidden(true)
    expect(media.paused).toBe(true)
    const nextMedia = createFakeRemoteMedia({ duration: 60 })
    await screen.rerender(<MediaPlayer media={nextMedia} pauseOnHidden />)
    setHidden(false)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(nextMedia.paused).toBe(true)
    setHidden(false)
  })

  it('registers and cleans up Media Session enterpictureinpicture and triggers PiP fallback on hidden', async () => {
    const handlers = new Map<string, (() => void) | null>()
    const setActionHandler = vi.fn((action: string, handler: (() => void) | null) => {
      handlers.set(action, handler)
    })
    const originalSession = navigator.mediaSession
    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      value: { setActionHandler },
    })

    const togglePip = vi.fn()
    const media = createFakeRemoteMedia({ duration: 120 })
    await media.play()

    const Probe = ({ enabled }: { enabled: boolean }) => {
      const player = usePlayer()
      useVisibilityPlayback({
        media,
        player,
        pauseOnHidden: true,
        autoPictureInPicture: enabled,
        inWindow: false,
        togglePictureInPicture: togglePip,
      })
      return null
    }

    try {
      const screen = await render(
        <MediaPlayer media={media}>
          <Probe enabled />
        </MediaPlayer>,
        box(),
      )
      await expect.poll(() => handlers.has('enterpictureinpicture')).toBe(true)

      setHidden(true)
      expect(togglePip).toHaveBeenCalledTimes(1)
      expect(media.paused).toBe(false)

      handlers.get('enterpictureinpicture')?.()
      expect(togglePip).toHaveBeenCalledTimes(2)

      await screen.rerender(
        <MediaPlayer media={media}>
          <Probe enabled={false} />
        </MediaPlayer>,
      )
      await expect.poll(() => handlers.get('enterpictureinpicture')).toBeNull()
    } finally {
      Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: originalSession })
      setHidden(false)
    }
  })

  it('acquires Screen Wake Lock while playing and visible, releases on pause/hidden/unmount, and guards late resolves', async () => {
    const released: number[] = []
    let resolveLate: ((sentinel: EventTarget & { release: () => Promise<void> }) => void) | undefined
    let reqCount = 0
    const request = vi.fn(() => {
      const id = ++reqCount
      if (id === 3) {
        return new Promise<EventTarget & { release: () => Promise<void> }>((resolve) => {
          resolveLate = resolve
        })
      }
      const sentinel = Object.assign(new EventTarget(), {
        release: vi.fn(async () => {
          released.push(id)
          sentinel.dispatchEvent(new Event('release'))
        }),
      })
      return Promise.resolve(sentinel)
    })

    const originalWakeLock = (navigator as Navigator & { wakeLock?: unknown }).wakeLock
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } })

    const media = createFakeRemoteMedia({ duration: 120 })
    const Probe = ({ enabled }: { enabled: boolean }) => {
      useWakeLock(media, enabled, false)
      return null
    }

    try {
      const screen = await render(
        <MediaPlayer media={media} wakeLock={false}>
          <Probe enabled />
        </MediaPlayer>,
        box(),
      )
      expect(request).not.toHaveBeenCalled()

      await media.play()
      await expect.poll(() => request).toHaveBeenCalledTimes(1)

      media.pause()
      await expect.poll(() => released).toEqual([1])

      await media.play()
      await expect.poll(() => request).toHaveBeenCalledTimes(2)

      setHidden(true)
      await expect.poll(() => released).toEqual([1, 2])

      setHidden(false)
      await expect.poll(() => request).toHaveBeenCalledTimes(3)
      // Unmount while request #3 is still in flight; late sentinel must be released immediately.
      await screen.unmount()
      let lateReleased = false
      resolveLate!(Object.assign(new EventTarget(), {
        release: async () => { lateReleased = true },
      }))
      await expect.poll(() => lateReleased).toBe(true)
    } finally {
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: originalWakeLock })
      setHidden(false)
    }
  })
})
