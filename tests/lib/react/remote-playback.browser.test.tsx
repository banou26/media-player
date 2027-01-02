import type { SourceState } from '../../../src/lib/react/source-feature'

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import { usePlayer } from '../../../src/lib/react/player'
import MediaPlayer from '../../../src/lib/react/video-player'

type RemoteState = 'disconnected' | 'connecting' | 'connected'

type FakeRemote = EventTarget & {
  state: RemoteState
  watchAvailability: ReturnType<typeof vi.fn>
  cancelWatchAvailability: ReturnType<typeof vi.fn>
  prompt: ReturnType<typeof vi.fn>
  fireAvailability: (available: boolean) => void
  setState: (next: RemoteState) => void
  callbacks: ((available: boolean) => void)[]
}

const createFakeRemote = (options: {
  watchError?: string
  watchPromise?: Promise<number>
  promptError?: string
} = {}): FakeRemote => {
  const callbacks: ((available: boolean) => void)[] = []
  let nextId = 40
  const target = new EventTarget() as FakeRemote
  target.state = 'disconnected'
  target.callbacks = callbacks
  target.watchAvailability = vi.fn((cb: (available: boolean) => void) => {
    callbacks.push(cb)
    if (options.watchPromise) return options.watchPromise
    if (options.watchError) return Promise.reject(new DOMException('failed', options.watchError))
    return Promise.resolve(++nextId)
  })
  target.cancelWatchAvailability = vi.fn(async () => {})
  target.prompt = vi.fn(async () => {
    if (options.promptError) throw new DOMException('failed', options.promptError)
  })
  target.fireAvailability = (available: boolean) => {
    for (const cb of callbacks) cb(available)
  }
  target.setState = (next: RemoteState) => {
    target.state = next
    target.dispatchEvent(new Event(next === 'connected' ? 'connect' : next === 'connecting' ? 'connecting' : 'disconnect'))
  }
  return target
}

const containers: HTMLElement[] = []

afterEach(() => {
  while (containers.length) containers.pop()!.remove()
  vi.restoreAllMocks()
})

const createVideo = (options: {
  remote?: FakeRemote | null
  disableRemotePlayback?: boolean | (() => boolean)
  disableAttr?: boolean
} = {}) => {
  const video = document.createElement('video')
  Object.defineProperty(video, 'remote', {
    configurable: true,
    get: () => (options.remote === undefined ? undefined : options.remote ?? undefined),
  })
  if (typeof options.disableRemotePlayback === 'function') {
    Object.defineProperty(video, 'disableRemotePlayback', {
      configurable: true,
      get: options.disableRemotePlayback,
    })
  } else if (options.disableRemotePlayback !== undefined) {
    Object.defineProperty(video, 'disableRemotePlayback', {
      configurable: true,
      get: () => options.disableRemotePlayback,
    })
  }
  if (options.disableAttr) video.setAttribute('disableremoteplayback', '')
  return video
}

const mount = async (
  video: HTMLVideoElement,
  props: { width?: number, height?: number, minimalUi?: boolean, children?: React.ReactNode } = {},
) => {
  const container = document.createElement('div')
  container.style.cssText = `width: ${props.width ?? 960}px; height: ${props.height ?? 540}px;`
  document.body.append(container)
  containers.push(container)
  const store: { set?: (patch: Partial<SourceState>) => void } = {}
  const Store = () => {
    store.set = usePlayer((state) => state.setSourceState)
    return null
  }
  const screen = await render(
    <MediaPlayer
      media={video}
      {...(props.minimalUi !== undefined ? { minimalUi: props.minimalUi } : {})}
      episodeNavigation={{ previous: { request: () => {} }, next: { request: () => {} } }}
      sourceSwitch={{ request: () => {} }}
    >
      <Store />
      {props.children}
    </MediaPlayer>,
    { container },
  )
  await expect.poll(() => !!screen.container.querySelector('.control-bar'), { timeout: 5_000 }).toBe(true)
  return { screen, root: screen.container, set: store.set! }
}

const tooltipOf = async (root: ParentNode, id: string) => {
  const anchor = root.querySelector(`[data-tooltip-id="${id}"]`) as HTMLElement
  const shown = () => root.querySelector(`[role="tooltip"][id="${id}"]`)
  await expect.poll(() => !shown(), { timeout: 5_000 }).toBe(true)
  const { left, top, width, height } = anchor.getBoundingClientRect()
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: left + width / 2, clientY: top + height / 2, bubbles: true, pointerType: 'mouse' }))
  anchor.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  await expect.poll(() => shown()?.textContent ?? '', { timeout: 5_000 }).not.toBe('')
  const text = shown()!.textContent!
  anchor.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
  await expect.poll(() => !!shown(), { timeout: 5_000 }).toBe(false)
  return text
}

const castButton = (root: ParentNode) => root.querySelector('button.remote-playback') as HTMLButtonElement | null

describe('remote playback casting control', () => {
  it('stays hidden and skips watchAvailability when remote is absent or disabled by property or attribute', async () => {
    const absent = await mount(createVideo({ remote: null }))
    await new Promise((r) => setTimeout(r, 30))
    expect(castButton(absent.root)).toBeNull()
    await absent.screen.unmount()

    const fakeProp = createFakeRemote()
    const disabledByProp = await mount(createVideo({ remote: fakeProp, disableRemotePlayback: true }))
    fakeProp.fireAvailability(true)
    await new Promise((r) => setTimeout(r, 30))
    expect(fakeProp.watchAvailability).not.toHaveBeenCalled()
    expect(castButton(disabledByProp.root)).toBeNull()
    await disabledByProp.screen.unmount()

    const fakeAttr = createFakeRemote()
    const disabledByAttr = await mount(createVideo({ remote: fakeAttr, disableRemotePlayback: false, disableAttr: true }))
    fakeAttr.fireAvailability(true)
    await new Promise((r) => setTimeout(r, 30))
    expect(fakeAttr.watchAvailability).not.toHaveBeenCalled()
    expect(castButton(disabledByAttr.root)).toBeNull()
    await disabledByAttr.screen.unmount()
  })

  it('shows when available, prompts synchronously, updates state and icon, hides when unavailable, and cancels by numeric ID', async () => {
    const fake = createFakeRemote()
    const { screen, root } = await mount(createVideo({ remote: fake, disableRemotePlayback: false }))
    await expect.poll(() => fake.watchAvailability).toHaveBeenCalledTimes(1)
    expect(castButton(root)).toBeNull()

    fake.fireAvailability(true)
    await expect.poll(() => castButton(root)).not.toBeNull()
    const btn = castButton(root)!
    expect(btn.getAttribute('data-state')).toBe('disconnected')
    expect(btn.getAttribute('aria-pressed')).toBe('false')
    expect(btn.getAttribute('aria-label')).toBe('Cast')
    expect(await tooltipOf(root, 'remote-playback')).toBe('Cast')
    const disconnectedSvg = btn.querySelector('svg')!.innerHTML

    let promptSeenSync = false
    fake.prompt.mockImplementationOnce(() => {
      promptSeenSync = true
      return Promise.resolve()
    })
    btn.click()
    expect(promptSeenSync).toBe(true)
    expect(fake.prompt).toHaveBeenCalledTimes(1)

    fake.setState('connecting')
    await expect.poll(() => btn.getAttribute('data-state')).toBe('connecting')
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(btn.getAttribute('aria-label')).toBe('Cast')
    expect(await tooltipOf(root, 'remote-playback')).toBe('Connecting...')

    fake.setState('connected')
    await expect.poll(() => btn.getAttribute('data-state')).toBe('connected')
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(btn.getAttribute('aria-label')).toBe('Cast')
    expect(await tooltipOf(root, 'remote-playback')).toBe('Casting')
    expect(btn.querySelector('svg')!.innerHTML).not.toBe(disconnectedSvg)

    fake.setState('disconnected')
    fake.fireAvailability(false)
    await expect.poll(() => castButton(root)).toBeNull()

    await screen.unmount()
    await expect.poll(() => fake.cancelWatchAvailability).toHaveBeenCalledWith(41)
    for (const call of fake.cancelWatchAvailability.mock.calls) {
      expect(call.length).toBe(1)
      expect(typeof call[0]).toBe('number')
    }
  })

  it('cancels with the exact numeric ID if unmounted before watchAvailability resolves', async () => {
    let resolveWatch!: (id: number) => void
    const pending = new Promise<number>((resolve) => { resolveWatch = resolve })
    const fake = createFakeRemote({ watchPromise: pending })
    const { screen } = await mount(createVideo({ remote: fake, disableRemotePlayback: false }))
    await expect.poll(() => fake.watchAvailability).toHaveBeenCalledTimes(1)

    await screen.unmount()
    expect(fake.cancelWatchAvailability).not.toHaveBeenCalled()

    resolveWatch(77)
    await expect.poll(() => fake.cancelWatchAvailability).toHaveBeenCalledWith(77)
  })

  it('reacts to disableremoteplayback toggling and re-checks the property inside availability callbacks', async () => {
    let getterDisabled = false
    const fake = createFakeRemote()
    const video = createVideo({ remote: fake, disableRemotePlayback: () => getterDisabled })
    const { screen, root } = await mount(video)
    await expect.poll(() => fake.watchAvailability).toHaveBeenCalledTimes(1)

    fake.fireAvailability(true)
    await expect.poll(() => castButton(root)).not.toBeNull()

    // Property flips true without mutating the attribute: availability callback must still block it.
    getterDisabled = true
    fake.fireAvailability(true)
    await expect.poll(() => castButton(root)).toBeNull()

    // Reset getter and toggle attribute (matching iOS ManagedMediaSource lifecycle).
    getterDisabled = false
    video.setAttribute('disableremoteplayback', '')
    await expect.poll(() => fake.cancelWatchAvailability).toHaveBeenCalledWith(41)
    expect(castButton(root)).toBeNull()

    video.removeAttribute('disableremoteplayback')
    await expect.poll(() => fake.watchAvailability).toHaveBeenCalledTimes(2)
    fake.callbacks[1]!(true)
    await expect.poll(() => castButton(root)).not.toBeNull()

    await screen.unmount()
    await expect.poll(() => fake.cancelWatchAvailability).toHaveBeenCalledWith(42)
  })

  it('falls back to visible on watchAvailability NotSupportedError, hides on prompt NotSupportedError/InvalidStateError, and stays visible on NotAllowedError/AbortError', async () => {
    const notSupported = createFakeRemote({ watchError: 'NotSupportedError', promptError: 'NotSupportedError' })
    const first = await mount(createVideo({ remote: notSupported, disableRemotePlayback: false }))
    await expect.poll(() => castButton(first.root)).not.toBeNull()
    castButton(first.root)!.click()
    await expect.poll(() => castButton(first.root)).toBeNull()
    await first.screen.unmount()

    const invalidState = createFakeRemote({ watchError: 'NotSupportedError', promptError: 'InvalidStateError' })
    const second = await mount(createVideo({ remote: invalidState, disableRemotePlayback: false }))
    await expect.poll(() => castButton(second.root)).not.toBeNull()
    castButton(second.root)!.click()
    await expect.poll(() => castButton(second.root)).toBeNull()
    await second.screen.unmount()

    const abortOrDenied = createFakeRemote({ watchError: 'NotSupportedError', promptError: 'AbortError' })
    const third = await mount(createVideo({ remote: abortOrDenied, disableRemotePlayback: false }))
    await expect.poll(() => castButton(third.root)).not.toBeNull()
    castButton(third.root)!.click()
    await new Promise((r) => setTimeout(r, 30))
    expect(castButton(third.root)).not.toBeNull()
    abortOrDenied.prompt.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'))
    castButton(third.root)!.click()
    await new Promise((r) => setTimeout(r, 30))
    expect(castButton(third.root)).not.toBeNull()
    await third.screen.unmount()
  })

  it('hides in minimal UI and in Document Picture-in-Picture', async () => {
    const fake = createFakeRemote()
    const { screen, root, set } = await mount(createVideo({ remote: fake, disableRemotePlayback: false }), { minimalUi: true })
    await expect.poll(() => fake.watchAvailability).toHaveBeenCalledTimes(1)
    fake.fireAvailability(true)
    await expect.poll(() => castButton(root)).not.toBeNull()
    expect(getComputedStyle(castButton(root)!).display).toBe('none')

    set({ inPictureInPictureWindow: true })
    await expect.poll(() => castButton(root)).toBeNull()
    await screen.unmount()
  })

  it('supports WebKit AirPlay fallback when W3C remote is absent', async () => {
    const video = document.createElement('video') as HTMLVideoElement & {
      webkitCurrentPlaybackTargetIsWireless: boolean
      webkitShowPlaybackTargetPicker: ReturnType<typeof vi.fn>
    }
    Object.defineProperty(video, 'remote', { configurable: true, get: () => undefined })
    video.webkitCurrentPlaybackTargetIsWireless = false
    video.webkitShowPlaybackTargetPicker = vi.fn()
    const { screen, root } = await mount(video)

    const avail = new Event('webkitplaybacktargetavailabilitychanged') as Event & { availability: string }
    avail.availability = 'available'
    video.dispatchEvent(avail)
    await expect.poll(() => castButton(root)).not.toBeNull()

    castButton(root)!.click()
    expect(video.webkitShowPlaybackTargetPicker).toHaveBeenCalledTimes(1)

    video.webkitCurrentPlaybackTargetIsWireless = true
    video.dispatchEvent(new Event('webkitcurrentplaybacktargetiswirelesschanged'))
    await expect.poll(() => castButton(root)?.getAttribute('data-state')).toBe('connected')

    // Synchronous throw from picker is swallowed without breaking the player.
    video.webkitShowPlaybackTargetPicker.mockImplementationOnce(() => {
      throw new DOMException('picker failed', 'InvalidStateError')
    })
    castButton(root)!.click()
    expect(castButton(root)?.getAttribute('data-state')).toBe('connected')

    // Toggling disableremoteplayback hides and disconnects the AirPlay control.
    video.setAttribute('disableremoteplayback', '')
    await expect.poll(() => castButton(root)).toBeNull()

    video.webkitCurrentPlaybackTargetIsWireless = false
    video.removeAttribute('disableremoteplayback')
    // Wait for the MutationObserver microtask to re-attach the AirPlay listener and sync state.
    await Promise.resolve()
    const reavail = new Event('webkitplaybacktargetavailabilitychanged') as Event & { availability: string }
    reavail.availability = 'available'
    video.dispatchEvent(reavail)
    await expect.poll(() => castButton(root)).not.toBeNull()
    expect(castButton(root)?.getAttribute('data-state')).toBe('disconnected')

    await screen.unmount()
  })

  it('survives synchronous cancelWatchAvailability throws and cancels when disabled mid-watch', async () => {
    const syncThrow = createFakeRemote()
    syncThrow.cancelWatchAvailability.mockImplementation(() => {
      throw new DOMException('gone', 'InvalidStateError')
    })
    const video1 = createVideo({ remote: syncThrow, disableRemotePlayback: false })
    const first = await mount(video1)
    await expect.poll(() => syncThrow.watchAvailability).toHaveBeenCalledTimes(1)
    syncThrow.fireAvailability(true)
    await expect.poll(() => castButton(first.root)).not.toBeNull()
    video1.setAttribute('disableremoteplayback', '')
    await expect.poll(() => syncThrow.cancelWatchAvailability).toHaveBeenCalledWith(41)
    await expect.poll(() => castButton(first.root)).toBeNull()
    await first.screen.unmount()

    let resolveWatch!: (id: number) => void
    const pending = new Promise<number>((resolve) => { resolveWatch = resolve })
    let getterDisabled = false
    const midFlip = createFakeRemote({ watchPromise: pending })
    const second = await mount(createVideo({ remote: midFlip, disableRemotePlayback: () => getterDisabled }))
    await expect.poll(() => midFlip.watchAvailability).toHaveBeenCalledTimes(1)
    getterDisabled = true
    resolveWatch(88)
    await expect.poll(() => midFlip.cancelWatchAvailability).toHaveBeenCalledWith(88)
    expect(castButton(second.root)).toBeNull()
    await second.screen.unmount()
  })

  it('fits cleanly inside the control bar at phone width 390x220', async () => {
    await page.viewport(390, 220)
    try {
      const fake = createFakeRemote()
      const { screen, root } = await mount(createVideo({ remote: fake, disableRemotePlayback: false }), { width: 390, height: 220 })
      await expect.poll(() => fake.watchAvailability).toHaveBeenCalledTimes(1)
      fake.fireAvailability(true)
      await expect.poll(() => castButton(root)).not.toBeNull()

      const bar = root.querySelector('.control-bar')!.getBoundingClientRect()
      const buttons = [...root.querySelectorAll<HTMLButtonElement>('.control-bar .actions button')].filter((b) => b.clientWidth > 0)
      const overflow = buttons.filter((b) => {
        const rect = b.getBoundingClientRect()
        return rect.left < bar.left - 0.5 || rect.right > bar.right + 0.5 || rect.bottom > bar.bottom + 0.5
      })
      expect(overflow).toEqual([])
      await screen.unmount()
    } finally {
      await page.viewport(1280, 720)
    }
  })
})
