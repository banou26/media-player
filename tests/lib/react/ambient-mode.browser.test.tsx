import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'
import { createFakeRemoteMedia } from './remote-media.fixture'

const containers: HTMLElement[] = []

const mountedBox = (width = 640, height = 360) => {
  const host = document.createElement('div')
  host.style.cssText = `position: relative; isolation: isolate; width: ${width + 120}px; height: ${height + 160}px; padding: 60px; background: #141414;`
  const container = document.createElement('div')
  container.style.cssText = `width: ${width}px; height: ${height}px;`
  host.append(container)
  document.body.append(host)
  containers.push(host)
  return { host, container }
}

const waitHasPaintedCanvas = async (canvas: HTMLCanvasElement) => {
  await expect.poll(() => {
    const ctx = canvas.getContext('2d')
    if (!ctx || canvas.width === 0 || canvas.height === 0) return 0
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let painted = 0
    for (let i = 3; i < data.length; i += 4) {
      if ((data[i] ?? 0) > 0) painted += 1
    }
    return painted
  }, { timeout: 15_000 }).toBeGreaterThan(0)
}

const httpSource = async (file: string) => {
  const head = await fetch(file, { method: 'HEAD' })
  const size = Number(head.headers.get('content-length'))
  if (!head.ok || !size) throw new Error(`${file} is missing; npm run fixtures makes it`)
  return {
    size,
    read: async (offset: number, length: number) => {
      const end = Math.min(offset + length, size) - 1
      if (end < offset) return new ArrayBuffer(0)
      return (await fetch(file, { headers: { range: `bytes=${offset}-${end}` } })).arrayBuffer()
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  while (containers.length) containers.pop()!.remove()
})

describe('ambient mode', () => {
  it('exposes ambient mode off by default in settings on local video and mounts on toggle', async () => {
    const { container } = mountedBox()
    const source = await httpSource('/test-video.mkv')
    const changes: boolean[] = []
    await render(
      <MediaPlayer
        {...source}
        {...playerAssets}
        onAmbientModeChange={(enabled) => changes.push(enabled)}
      />,
      { container },
    )
    await expect.poll(
      () => !!container.querySelector('button.settings') && !!container.querySelector('video'),
      { timeout: 10_000 },
    ).toBe(true)

    const video = container.querySelector('video')!
    video.muted = true
    await video.play().catch(() => {})
    await expect.poll(() => video.readyState >= 2, { timeout: 10_000 }).toBe(true)

    expect(container.querySelector('[data-ambient-glow]')).toBeNull()
    expect(container.querySelector('[data-ambient-bars]')).toBeNull()
    expect(getComputedStyle(container.firstElementChild!).overflow).toBe('hidden')

    ;(container.querySelector('button.settings') as HTMLButtonElement).click()
    await expect.poll(() => !!container.querySelector('.popover.menu'), { timeout: 5_000 }).toBe(true)

    const switches = [...container.querySelectorAll<HTMLElement>('.popover.menu [role="switch"]')]
    const labels = switches.map((el) => el.textContent?.trim() ?? '')
    const normalizeIndex = labels.findIndex((text) => text.startsWith('Normalize volume'))
    const ambientIndex = labels.findIndex((text) => text.startsWith('Ambient mode'))
    expect(normalizeIndex).toBeGreaterThanOrEqual(0)
    expect(ambientIndex).toBeGreaterThan(normalizeIndex)

    const ambientSwitch = switches[ambientIndex]!
    expect(ambientSwitch.getAttribute('aria-checked')).toBe('false')

    ambientSwitch.click()

    await expect.poll(() => ambientSwitch.getAttribute('aria-checked'), { timeout: 5_000 }).toBe('true')
    await expect.poll(
      () => container.querySelector('[data-ambient-glow]')?.getAttribute('data-active'),
      { timeout: 5_000 },
    ).toBe('true')
    await expect.poll(
      () => container.querySelector('[data-ambient-bars]')?.getAttribute('data-active'),
      { timeout: 5_000 },
    ).toBe('true')
    expect(getComputedStyle(container.firstElementChild!).overflow).toBe('visible')
    expect(changes).toEqual([true])

    const glowCanvas = container.querySelector('[data-ambient-glow] canvas') as HTMLCanvasElement
    const barsCanvas = container.querySelector('[data-ambient-bars] canvas') as HTMLCanvasElement
    await waitHasPaintedCanvas(glowCanvas)
    await waitHasPaintedCanvas(barsCanvas)

    ambientSwitch.click()

    await expect.poll(() => ambientSwitch.getAttribute('aria-checked'), { timeout: 5_000 }).toBe('false')
    await expect.poll(
      () => container.querySelector('[data-ambient-glow]')?.getAttribute('data-active'),
      { timeout: 5_000 },
    ).toBe('false')
    await expect.poll(
      () => container.querySelector('[data-ambient-bars]')?.getAttribute('data-active'),
      { timeout: 5_000 },
    ).toBe('false')
    expect(getComputedStyle(container.firstElementChild!).overflow).toBe('hidden')
    const barsEl = container.querySelector('[data-ambient-bars]')!
    expect(getComputedStyle(barsEl.parentElement!).backgroundColor).toBe('rgb(0, 0, 0)')
    expect(changes).toEqual([true, false])
  })

  it('hides the ambient mode switch when ambientMode={null} on local video', async () => {
    const { container } = mountedBox()
    const source = await httpSource('/test-video.mkv')
    await render(<MediaPlayer {...source} {...playerAssets} ambientMode={null} />, { container })
    await expect.poll(() => !!container.querySelector('button.settings'), { timeout: 5_000 }).toBe(true)

    expect(container.querySelector('[data-ambient-glow]')).toBeNull()
    expect(container.querySelector('[data-ambient-bars]')).toBeNull()
    expect(getComputedStyle(container.firstElementChild!).overflow).toBe('hidden')

    ;(container.querySelector('button.settings') as HTMLButtonElement).click()
    await expect.poll(() => !!container.querySelector('.popover.menu'), { timeout: 5_000 }).toBe(true)
    const switches = [...container.querySelectorAll('.popover.menu [role="switch"]')].map((el) => el.textContent)
    expect(switches.some((text) => text?.includes('Ambient mode'))).toBe(false)
  })

  it('hides the ambient mode switch automatically for non-video remote media', async () => {
    const { container } = mountedBox()
    await render(<MediaPlayer media={createFakeRemoteMedia()} />, { container })
    await expect.poll(() => !!container.querySelector('button.settings'), { timeout: 5_000 }).toBe(true)

    expect(container.querySelector('[data-ambient-glow]')).toBeNull()
    expect(container.querySelector('[data-ambient-bars]')).toBeNull()
    expect(getComputedStyle(container.firstElementChild!).overflow).toBe('hidden')

    ;(container.querySelector('button.settings') as HTMLButtonElement).click()
    await expect.poll(() => !!container.querySelector('.popover.menu'), { timeout: 5_000 }).toBe(true)
    const switches = [...container.querySelectorAll('.popover.menu [role="switch"]')].map((el) => el.textContent)
    expect(switches.some((text) => text?.includes('Ambient mode'))).toBe(false)
  })

  it('renders outer halo and inner pillarbox bars from live video frames, leaves host clicks alone, and toggles in Settings', async () => {
    const { host, container } = mountedBox(760, 220)
    const siblingButton = document.createElement('button')
    siblingButton.textContent = 'Host action'
    siblingButton.style.cssText = 'margin-top: 24px;'
    host.append(siblingButton)

    const videoEl = document.createElement('video')
    videoEl.src = '/test-video.mp4'
    videoEl.muted = true
    videoEl.loop = true
    videoEl.playsInline = true
    videoEl.autoplay = true

    const onAmbientModeChange = vi.fn()
    const renderPlayer = (fullscreenActive: boolean) => (
      <MediaPlayer
        media={videoEl}
        ambientMode={true}
        onAmbientModeChange={onAmbientModeChange}
        fullscreen={{ active: fullscreenActive, request: () => {} }}
      >
        <div
          ref={(slot) => {
            if (slot && !slot.contains(videoEl)) slot.append(videoEl)
          }}
          style={{ width: '100%', height: '100%' }}
        />
      </MediaPlayer>
    )

    const screen = await render(renderPlayer(false), { container })
    await expect.poll(() => videoEl.readyState >= 2 && videoEl.videoWidth > 0, { timeout: 15_000 }).toBe(true)

    const glow = container.querySelector<HTMLElement>('[data-ambient-glow]')!
    const bars = container.querySelector<HTMLElement>('[data-ambient-bars]')!
    expect(glow).not.toBeNull()
    expect(bars).not.toBeNull()
    await expect.poll(() => glow.dataset.active, { timeout: 5_000 }).toBe('true')
    await expect.poll(() => bars.dataset.active, { timeout: 5_000 }).toBe('true')

    await waitHasPaintedCanvas(glow.querySelector('canvas')!)
    await waitHasPaintedCanvas(bars.querySelector('canvas')!)

    // Outer glow extends past the player frame yet layers at z-index -1 behind unpositioned host content.
    const frameBox = container.querySelector('.media-player-frame')!.getBoundingClientRect()
    const glowBox = glow.getBoundingClientRect()
    expect(glowBox.left).toBeLessThan(frameBox.left)
    expect(glowBox.right).toBeGreaterThan(frameBox.right)
    expect(glowBox.bottom).toBeGreaterThan(frameBox.bottom)
    expect(getComputedStyle(glow).zIndex).toBe('-1')

    const siblingRect = siblingButton.getBoundingClientRect()
    glow.style.pointerEvents = 'auto'
    try {
      const hit = document.elementFromPoint(siblingRect.left + siblingRect.width / 2, siblingRect.top + siblingRect.height / 2)
      expect(hit).toBe(siblingButton)
    } finally {
      glow.style.pointerEvents = ''
    }

    // Active bars paint behind even a wrapper-nested <video>, leaving picture above bars and backgrounds transparent.
    const videoWrapper = container.querySelector('.video')!
    expect(getComputedStyle(videoWrapper).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect(getComputedStyle(videoEl).backgroundColor).toBe('rgba(0, 0, 0, 0)')

    const videoRect = videoEl.getBoundingClientRect()
    bars.style.pointerEvents = 'auto'
    try {
      const hit = document.elementFromPoint(videoRect.left + videoRect.width / 2, videoRect.top + videoRect.height / 2)
      expect(hit).toBe(videoEl)
    } finally {
      bars.style.pointerEvents = ''
    }

    // Settings exposes Ambient mode switch and toggles both layers + callback.
    ;(container.querySelector('button.settings') as HTMLButtonElement).click()
    await expect.poll(() => !!container.querySelector('.popover.menu'), { timeout: 5_000 }).toBe(true)
    const ambientSwitch = [...container.querySelectorAll<HTMLElement>('.popover.menu [role="switch"]')]
      .find((row) => row.textContent?.includes('Ambient mode'))!
    expect(ambientSwitch).toBeDefined()
    expect(ambientSwitch.getAttribute('aria-checked')).toBe('true')

    ambientSwitch.click()
    await expect.poll(() => glow.dataset.active, { timeout: 5_000 }).toBe('false')
    expect(bars.dataset.active).toBe('false')
    expect(onAmbientModeChange).toHaveBeenLastCalledWith(false)
    expect(getComputedStyle(videoWrapper).backgroundColor).toBe('rgb(0, 0, 0)')
    expect(getComputedStyle(videoEl).backgroundColor).toBe('rgb(0, 0, 0)')

    ambientSwitch.click()
    await expect.poll(() => glow.dataset.active, { timeout: 5_000 }).toBe('true')
    expect(onAmbientModeChange).toHaveBeenLastCalledWith(true)

    // Entering host-managed fullscreen removes both ambient layers.
    await screen.rerender(renderPlayer(true))
    await expect.poll(() => container.querySelector('[data-ambient-glow]'), { timeout: 5_000 }).toBeNull()
    expect(container.querySelector('[data-ambient-bars]')).toBeNull()
  }, 30_000)

  it('samples local libav playback and honors options (area, spread, fillMode, glow/bars toggles)', async () => {
    const { container } = mountedBox(640, 360)
    const source = await httpSource('/test-video.mkv')

    await render(
      <MediaPlayer
        {...source}
        {...playerAssets}
        ambientMode={{ area: 'sides', spread: 150, fillMode: 'vivid', bars: false }}
        autoplay
      />,
      { container },
    )

    const glow = container.querySelector<HTMLElement>('[data-ambient-glow]')!
    expect(glow).not.toBeNull()
    expect(container.querySelector('[data-ambient-bars]')).toBeNull()
    expect(glow.dataset.ambientArea).toBe('sides')
    expect(glow.dataset.ambientSpread).toBe('150')
    expect(glow.dataset.ambientFillMode).toBe('vivid')
    await waitHasPaintedCanvas(glow.querySelector('canvas')!)
  }, 30_000)

  it('makes frame, chrome, and video transparent in full-page mode without covering unpositioned host controls', async () => {
    const { host, container } = mountedBox(640, 360)
    const siblingButton = document.createElement('button')
    siblingButton.textContent = 'Page action'
    siblingButton.style.cssText = 'margin-top: 24px;'
    host.append(siblingButton)

    const videoEl = document.createElement('video')
    videoEl.src = '/test-video.mp4'
    videoEl.muted = true
    videoEl.loop = true
    videoEl.playsInline = true
    videoEl.autoplay = true

    await render(
      <MediaPlayer media={videoEl} ambientMode={{ area: 'full-page' }}>
        <div
          ref={(slot) => {
            if (slot && !slot.contains(videoEl)) slot.append(videoEl)
          }}
          style={{ width: '100%', height: '100%' }}
        />
      </MediaPlayer>,
      { container },
    )

    await expect.poll(() => videoEl.readyState >= 2 && videoEl.videoWidth > 0, { timeout: 15_000 }).toBe(true)

    const glow = container.querySelector<HTMLElement>('[data-ambient-glow]')!
    await expect.poll(() => glow.dataset.active, { timeout: 5_000 }).toBe('true')
    await waitHasPaintedCanvas(glow.querySelector('canvas')!)

    const frame = container.querySelector<HTMLElement>('.media-player-frame')!
    const seamless = () => frame.querySelector<HTMLElement>('[data-ambient-seamless="true"]')
    await expect.poll(seamless).not.toBeNull()
    const chrome = seamless()!
    const videoWrapper = chrome.querySelector<HTMLElement>('.video')!
    expect(getComputedStyle(glow).position).toBe('fixed')
    expect(getComputedStyle(glow).zIndex).toBe('-1')
    expect(getComputedStyle(frame).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect(getComputedStyle(chrome).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect(getComputedStyle(videoWrapper).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect(getComputedStyle(videoEl).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect(container.querySelector<HTMLElement>('[data-ambient-bars]')?.dataset.active).toBe('false')

    const siblingRect = siblingButton.getBoundingClientRect()
    glow.style.pointerEvents = 'auto'
    try {
      const hit = document.elementFromPoint(siblingRect.left + siblingRect.width / 2, siblingRect.top + siblingRect.height / 2)
      expect(hit).toBe(siblingButton)
    } finally {
      glow.style.pointerEvents = ''
    }
  }, 30_000)

  it('pauses both ambient layers end to end when prefers-reduced-motion: reduce is set', async () => {
    const originalMatchMedia = window.matchMedia.bind(window)
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
      if (query.includes('prefers-reduced-motion')) {
        return {
          matches: true,
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        } as unknown as MediaQueryList
      }
      return originalMatchMedia(query)
    })

    const { container } = mountedBox(640, 360)
    const videoEl = document.createElement('video')
    videoEl.src = '/test-video.mp4'
    videoEl.muted = true
    videoEl.loop = true
    videoEl.playsInline = true
    videoEl.autoplay = true

    await render(
      <MediaPlayer media={videoEl} ambientMode={true}>
        <div
          ref={(slot) => {
            if (slot && !slot.contains(videoEl)) slot.append(videoEl)
          }}
          style={{ width: '100%', height: '100%' }}
        />
      </MediaPlayer>,
      { container },
    )

    await expect.poll(() => videoEl.readyState >= 2 && videoEl.videoWidth > 0, { timeout: 15_000 }).toBe(true)

    const glow = container.querySelector<HTMLElement>('[data-ambient-glow]')!
    const bars = container.querySelector<HTMLElement>('[data-ambient-bars]')!
    expect(glow.dataset.active).toBe('false')
    expect(bars.dataset.active).toBe('false')

    const hasPainted = (canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext('2d')
      if (!ctx || canvas.width === 0 || canvas.height === 0) return false
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
      for (let i = 3; i < data.length; i += 4) {
        if ((data[i] ?? 0) > 0) return true
      }
      return false
    }
    expect(hasPainted(glow.querySelector('canvas')!)).toBe(false)
    expect(hasPainted(bars.querySelector('canvas')!)).toBe(false)
  }, 30_000)
})
