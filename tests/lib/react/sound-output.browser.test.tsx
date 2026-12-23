import type { PlayerSettings } from '../../../src/lib/react/settings'

import { userEvent } from 'vite-plus/test/browser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { chooseSoundOutput } from '../../../src/lib/audio/sound-output'
import { attachVolumeNormalizer } from '../../../src/lib/audio/volume-normalizer'
import { playerAssets } from '../../../src/asset-urls'

type SinkContext = AudioContext & { setSinkId: (sink: string | { type: 'none' }) => Promise<void> }

const HEADPHONES = { deviceId: 'id-of-the-headphones', label: 'Kitchen Headphones' }
const SPEAKERS = { deviceId: 'id-of-the-speakers', label: 'Desk Speakers' }
const LONG = { deviceId: 'id-of-the-amplifier', label: 'Amplifier of a maker who likes long names (USB Audio 2.0, 96 kHz)' }

const httpSource = async (url: string) => {
  const size = Number((await fetch(url, { method: 'HEAD' })).headers.get('content-length'))
  if (!size) throw new Error('run `node scripts/fixture.mjs` to generate the test media')
  return {
    size,
    read: async (offset: number, length: number) => {
      const end = Math.min(offset + length, size) - 1
      if (end < offset) return new ArrayBuffer(0)
      return (await fetch(url, { headers: { range: `bytes=${offset}-${end}` } })).arrayBuffer()
    },
  }
}

/**
 * Two devices beside the system's default, in a browser that acts on them as Chromium was measured to: names only once
 * the microphone was allowed, a routed element that refuses an output of its own, and a context that stops with the
 * device it plays on and does not run again before it has another.
 */
const fakeDevices = () => {
  const devices = {
    plugged: [HEADPHONES, SPEAKERS],
    named: false,
    /** What the viewer answers when asked for the microphone. */
    answer: () => Promise.resolve(),
    asked: vi.fn(),
    stopped: vi.fn(),
    /** Set for a device that is listed and does not open. */
    broken: false,
    /** Set while there is no output at all, and so no default either, which Chromium refuses to a context then. */
    none: false,
    /** Settles once a device an element is sent to has opened. */
    opens: () => Promise.resolve(),
    /** Set while autoplay rules hold every new context back. */
    held: false,
    /** Called when a context tries to run again on a device that is gone. */
    stuck: vi.fn(),
    contexts: [] as AudioContext[],
    /** Where the sound of `element` comes out. */
    playsOn: (element: HTMLMediaElement) => sinks.get(routes.get(element) ?? element) ?? '',
    routes: (element: HTMLMediaElement) => routes.has(element),
    unplug: ({ deviceId }: { deviceId: string }) => {
      devices.plugged = devices.plugged.filter((device) => device.deviceId !== deviceId)
      return devices.contexts.filter((context) => sinks.get(context) === deviceId)
    },
  }
  const sinks = new Map<object, string>()
  const routes = new Map<HTMLMediaElement, AudioContext>()
  const missing = (id: string) => id !== '' && (devices.broken || !devices.plugged.some(({ deviceId }) => deviceId === id))
  const refuse = (id: string) => { throw new DOMException(`the device ${id} is not found`, 'NotFoundError') }

  const entry = (kind: MediaDeviceKind, { deviceId, label }: { deviceId: string, label: string }) =>
    ({ kind, deviceId, label, groupId: '', toJSON: () => ({}) })
  vi.spyOn(navigator.mediaDevices, 'enumerateDevices').mockImplementation(async () => devices.named
    ? [
      entry('audioinput', { deviceId: 'mic', label: 'Microphone' }),
      ...[{ deviceId: 'default', label: 'Default - Desk Speakers' }, { deviceId: 'communications', label: 'Communications - Desk Speakers' }, ...devices.plugged]
        .map((device) => entry('audiooutput', device)),
    ]
    : [entry('audioinput', { deviceId: '', label: '' }), entry('audiooutput', { deviceId: '', label: '' })])
  vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockImplementation(async (constraints) => {
    devices.asked(constraints)
    await devices.answer()
    devices.named = true
    return { getTracks: () => [{ stop: devices.stopped }] } as unknown as MediaStream
  })

  vi.spyOn(HTMLMediaElement.prototype, 'setSinkId').mockImplementation(async function (this: HTMLMediaElement, id) {
    if (missing(id)) refuse(id)
    await devices.opens()
    if (routes.has(this)) throw new DOMException('The operation could not be performed and was aborted', 'AbortError')
    sinks.set(this, id)
  })
  vi.spyOn(HTMLMediaElement.prototype, 'sinkId', 'get').mockImplementation(function (this: HTMLMediaElement) { return sinks.get(this) ?? '' })
  const Native = AudioContext as unknown as { new (options?: AudioContextOptions): SinkContext, prototype: SinkContext }
  const { setSinkId, resume, createMediaElementSource } = Native.prototype
  vi.spyOn(Native.prototype, 'setSinkId').mockImplementation(async function (this: SinkContext, id) {
    if (missing(String(id)) || devices.none) refuse(String(id))
    sinks.set(this, String(id))
    // the real switch, so the context stops and runs again as it does in one
    await setSinkId.call(this, id === '' ? '' : { type: 'none' })
  })
  vi.spyOn(Native.prototype, 'resume').mockImplementation(async function (this: SinkContext) {
    if (devices.held) return new Promise(() => {})
    if (missing(sinks.get(this) ?? '')) {
      devices.stuck()
      throw new DOMException('the output is gone', 'InvalidStateError')
    }
    return resume.call(this)
  })
  vi.spyOn(Native.prototype, 'createMediaElementSource').mockImplementation(function (this: SinkContext, element) {
    routes.set(element, this)
    return createMediaElementSource.call(this, element)
  })
  vi.stubGlobal('AudioContext', class extends Native {
    constructor({ sinkId = '', ...options }: AudioContextOptions & { sinkId?: string } = {}) {
      super(options)
      sinks.set(this, sinkId)
      devices.contexts.push(this)
      if (devices.held) void this.suspend()
    }
  })
  return devices
}

/** Leaves a browser where only an element can change output, until the function it returns is called. */
const withoutContextSinks = () => {
  const owner = Object.getPrototypeOf(AudioContext.prototype) as object
  const native = Object.getOwnPropertyDescriptor(owner, 'setSinkId')!
  Reflect.deleteProperty(owner, 'setSinkId')
  return () => { Object.defineProperty(owner, 'setSinkId', native) }
}

const added: Element[] = []
const mount = async (props: Record<string, unknown> = {}, url = '/loud-tone.mkv') => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  added.push(container)
  const screen = await render(<MediaPlayer {...await httpSource(url)} {...playerAssets} autoplay {...props} />, { container })
  return drive(screen, container)
}
const drive = async (screen: Awaited<ReturnType<typeof render>>, root: Element) => {
  await expect.poll(() => root.querySelector('video')?.currentTime ?? 0, { timeout: 30_000 }).toBeGreaterThan(0.3)
  const video = root.querySelector('video')!
  const rows = () => [...root.querySelectorAll<HTMLElement>('.popover > div')]
  const row = (name: string) => rows().find(({ firstElementChild }) => firstElementChild?.textContent === name)
  const texts = () => rows().map(({ textContent }) => textContent)
  const press = async (name: string) => {
    await expect.poll(() => !!row(name), { timeout: 5_000 }).toBe(true)
    await userEvent.click(row(name)!)
  }
  const openSettings = async () => {
    await userEvent.click(root.querySelector('button.settings')!)
    await expect.poll(() => !!row('Playback speed')).toBe(true)
  }
  const openOutputs = async () => { await openSettings(); await press('Sound output') }
  const closed = () => expect.poll(() => root.querySelector('.popover'), { timeout: 5_000 }).toBeNull()
  return { screen, root, video, rows, row, texts, press, openSettings, openOutputs, closed }
}

const plays = async (video: HTMLVideoElement) => {
  const from = video.currentTime
  await expect.poll(() => video.currentTime - from, { timeout: 5_000 }).toBeGreaterThan(0.3)
}
const routed = (devices: ReturnType<typeof fakeDevices>, video: HTMLVideoElement) =>
  expect.poll(() => devices.routes(video) && devices.contexts.at(-1)!.state, { timeout: 10_000 }).toBe('running')

describe('the sound output', () => {
  // a trusted click first, so neither the element nor an AudioContext is held back by autoplay rules
  beforeEach(async () => { await userEvent.click(document.body) })
  afterEach(async () => {
    await chooseSoundOutput(null).catch(() => {})
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    for (const element of added.splice(0)) element.remove()
  })

  it('asks nothing before its row is pressed, then for the microphone alone, with the page open all the while', async () => {
    const devices = fakeDevices()
    let allow = () => {}
    devices.answer = () => new Promise((resolve) => { allow = resolve })
    const { openSettings, press, row, texts, closed, video, root } = await mount()
    await routed(devices, video)
    await openSettings()
    expect(row('Sound output')?.textContent).toBe('Sound output')
    // nor does an error of the sound touch the output, which is the default already
    devices.contexts[0]!.dispatchEvent(new Event('error'))
    expect((AudioContext.prototype as SinkContext).setSinkId).not.toHaveBeenCalled()
    expect(navigator.mediaDevices.enumerateDevices).not.toHaveBeenCalled()

    await press('Sound output')
    await expect.poll(() => devices.asked.mock.calls.length).toBe(1)
    expect(devices.asked).toHaveBeenCalledWith({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
    window.dispatchEvent(new Event('blur'))
    await expect.poll(texts).toEqual(['Sound output', 'System default✓'])
    expect(devices.stopped).not.toHaveBeenCalled()
    allow()
    await expect.poll(texts).toEqual(['Sound output', 'System default✓', 'Kitchen Headphones', 'Desk Speakers'])
    expect(devices.stopped).toHaveBeenCalledTimes(1)

    // the focus can also go just after the answer has come, and any other page closes then as ever
    window.dispatchEvent(new Event('blur'))
    await userEvent.click(root.querySelector('.popover .back')!)
    await expect.poll(() => !!row('Playback speed')).toBe(true)
    window.dispatchEvent(new Event('blur'))
    await closed()
    await openSettings()
    await press('Sound output')
    await expect.poll(() => texts().length).toBe(4)
    expect(devices.asked).toHaveBeenCalledTimes(1)
  }, 60_000)

  it.each([
    ['refuses the microphone', 'NotAllowedError'],
    ['has none', 'NotFoundError'],
  ])('says that there is no other device to a viewer who %s, and plays on', async (_, name) => {
    const devices = fakeDevices()
    devices.answer = () => Promise.reject(new DOMException('no', name))
    const { openOutputs, texts, press, video, closed } = await mount()
    await openOutputs()
    await expect.poll(texts).toEqual(['Sound output', 'System default✓', 'No other device found'])
    await press('System default')
    await closed()
    expect(devices.playsOn(video)).toBe('')
    await plays(video)
  }, 60_000)

  it('lets go of the microphone when the devices cannot be listed after all', async () => {
    const devices = fakeDevices()
    const { openOutputs, texts } = await mount()
    vi.mocked(navigator.mediaDevices.enumerateDevices).mockResolvedValueOnce([]).mockRejectedValueOnce(new DOMException('no', 'InvalidStateError'))
    await openOutputs()
    await expect.poll(texts).toEqual(['Sound output', 'System default✓', 'No other device found'])
    expect(devices.stopped).toHaveBeenCalledTimes(1)
  }, 60_000)

  it('moves the sound of a routed player and back, by pointer and by keyboard', async () => {
    const devices = fakeDevices()
    const { openOutputs, openSettings, press, row, closed, video, root } = await mount()
    await routed(devices, video)
    await openOutputs()
    await press('Kitchen Headphones')
    await closed()
    expect(devices.playsOn(video)).toBe(HEADPHONES.deviceId)
    await plays(video)
    await openSettings()
    expect(row('Sound output')?.textContent).toBe('Sound outputKitchen Headphones')

    row('Sound output')!.focus()
    await userEvent.keyboard('{Enter}')
    await expect.poll(() => root.querySelector('.popover [aria-pressed="true"] .track-label')?.textContent).toBe('Kitchen Headphones')
    row('System default')!.focus()
    await userEvent.keyboard('{Enter}')
    await closed()
    expect(devices.playsOn(video)).toBe('')
    await plays(video)
    expect(devices.contexts.length).toBe(1)
  }, 60_000)

  it('stays where it was put when the normalizer is switched on after it', async () => {
    const devices = fakeDevices()
    const { openOutputs, openSettings, press, closed, video } = await mount({ normalizeVolume: false })
    await openOutputs()
    await press('Kitchen Headphones')
    await closed()
    expect(devices.playsOn(video)).toBe(HEADPHONES.deviceId)
    expect(devices.contexts).toEqual([])

    await openSettings()
    await press('Normalize volume')
    await routed(devices, video)
    expect(devices.playsOn(video)).toBe(HEADPHONES.deviceId)
    await plays(video)
  }, 60_000)

  it('moves a player whose normalizer did not load, too', async () => {
    const devices = fakeDevices()
    const { openSettings, press, row, closed, video } = await mount({ normalizerWorkletUrl: 'data:text/javascript,' })
    await openSettings()
    await expect.poll(() => row('Normalize volume')?.textContent).toBe('Normalize volumeUnavailable')
    await press('Sound output')
    await press('Kitchen Headphones')
    await closed()
    expect(devices.playsOn(video)).toBe(HEADPHONES.deviceId)
  }, 60_000)

  it('follows into the next file, on the same element and on a new one', async () => {
    const devices = fakeDevices()
    const { screen, root, openOutputs, press, closed, video } = await mount()
    await routed(devices, video)
    await openOutputs()
    await press('Kitchen Headphones')
    await closed()

    const { src } = video
    const next = await httpSource('/short-gop-tone.mkv')
    await screen.rerender(<MediaPlayer {...next} {...playerAssets} autoplay />)
    await expect.poll(() => video.src !== src && video.currentTime > 0.5, { timeout: 30_000 }).toBe(true)
    expect(devices.playsOn(video)).toBe(HEADPHONES.deviceId)

    // what an app does that gives each file a player of its own, here one that is never routed
    await screen.rerender(<MediaPlayer key='next' {...next} {...playerAssets} normalizeVolume={false} autoplay />)
    await expect.poll(() => root.querySelector('video') !== video).toBe(true)
    const second = await drive(screen, root)
    expect(devices.playsOn(second.video)).toBe(HEADPHONES.deviceId)
    await second.openSettings()
    expect(second.row('Sound output')?.textContent).toBe('Sound outputKitchen Headphones')
  }, 90_000)

  it('can be put back on the default once the viewer has blocked the microphone', async () => {
    const devices = fakeDevices()
    await chooseSoundOutput({ id: HEADPHONES.deviceId, label: HEADPHONES.label })
    devices.answer = () => Promise.reject(new DOMException('no', 'NotAllowedError'))
    vi.spyOn(navigator.permissions, 'query').mockResolvedValue({ state: 'denied' } as PermissionStatus)
    const { openOutputs, openSettings, press, row, closed, video } = await mount()
    expect(devices.playsOn(video)).toBe(HEADPHONES.deviceId)
    await openOutputs()
    await press('System default')
    await closed()
    expect(devices.playsOn(video)).toBe('')
    await openSettings()
    expect(row('Sound output')).toBeUndefined()
  }, 60_000)

  it('plays a new file on the chosen device while its context is still held back, and once it is routed', async () => {
    const devices = fakeDevices()
    await chooseSoundOutput({ id: HEADPHONES.deviceId, label: HEADPHONES.label })
    devices.held = true
    const { video } = await mount()
    expect([devices.contexts.length, devices.routes(video)]).toEqual([1, false])
    expect(devices.playsOn(video)).toBe(HEADPHONES.deviceId)
    devices.held = false
    document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await routed(devices, video)
    expect(devices.playsOn(video)).toBe(HEADPHONES.deviceId)
    await plays(video)
  }, 60_000)

  it('is kept when a new file is routed before the device has opened for its element', async () => {
    const devices = fakeDevices()
    await chooseSoundOutput({ id: HEADPHONES.deviceId, label: HEADPHONES.label })
    let open = () => {}
    devices.opens = () => new Promise((resolve) => { open = resolve })
    const { video, openSettings, row } = await mount()
    await routed(devices, video)
    open()
    await openSettings()
    expect(row('Sound output')?.textContent).toBe('Sound outputKitchen Headphones')
    expect(devices.playsOn(video)).toBe(HEADPHONES.deviceId)
  }, 60_000)

  it('is one choice for every player of the page, a video element of the app included', async () => {
    const devices = fakeDevices()
    const element = document.createElement('video')
    const container = document.createElement('div')
    document.body.append(container)
    added.push(container)
    await render(<MediaPlayer media={element}>{null}</MediaPlayer>, { container })
    const { openOutputs, press, closed, video } = await mount()
    await routed(devices, video)
    await openOutputs()
    await press('Desk Speakers')
    await closed()
    expect([devices.playsOn(video), devices.playsOn(element)]).toEqual([SPEAKERS.deviceId, SPEAKERS.deviceId])
    container.querySelector<HTMLElement>('button.settings')!.click()
    await expect.poll(() => container.querySelector('.sound-output')?.textContent).toBe('Sound outputDesk Speakers')
  }, 60_000)

  it('does not last on an element that had no player when the default was chosen again', async () => {
    const devices = fakeDevices()
    const element = document.createElement('video')
    const screen = await render(<MediaPlayer media={element}>{null}</MediaPlayer>)
    await chooseSoundOutput({ id: HEADPHONES.deviceId, label: HEADPHONES.label })
    await screen.unmount()
    await chooseSoundOutput(null)
    expect(devices.playsOn(element)).toBe(HEADPHONES.deviceId)
    await render(<MediaPlayer media={element}>{null}</MediaPlayer>)
    await expect.poll(() => devices.playsOn(element)).toBe('')
  })

  it.each(['the context stops', 'the browser says so'])('comes back on the default device once the chosen one is unplugged and %s', async (sign) => {
    const devices = fakeDevices()
    const { openOutputs, openSettings, press, row, closed, video } = await mount()
    await routed(devices, video)
    await openOutputs()
    await press('Kitchen Headphones')
    await closed()

    // another device going says nothing about this one, and neither do names the browser hides again
    devices.unplug(SPEAKERS)
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
    devices.named = false
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
    await plays(video)
    expect(devices.playsOn(video)).toBe(HEADPHONES.deviceId)

    devices.named = true
    const [context] = devices.unplug(HEADPHONES)
    if (sign === 'the context stops') {
      await context!.suspend()
      await expect.poll(() => devices.stuck.mock.calls.length).toBeGreaterThan(0)
      context!.dispatchEvent(new Event('error'))
    } else navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
    await expect.poll(() => devices.playsOn(video)).toBe('')
    await expect.poll(() => context!.state).toBe('running')
    await plays(video)
    await openSettings()
    expect(row('Sound output')?.textContent).toBe('Sound output')
  }, 60_000)

  it('comes back with the next device when the only one was unplugged', async () => {
    const devices = fakeDevices()
    const { openOutputs, press, closed, video } = await mount()
    await routed(devices, video)
    await openOutputs()
    await press('Kitchen Headphones')
    await closed()
    // the context stops for the switch, and on a slow machine runs again only after the menu has closed
    await plays(video)

    const [context] = devices.unplug(HEADPHONES)
    devices.none = true
    await context!.suspend()
    context!.dispatchEvent(new Event('error'))
    await expect.poll(() => devices.stuck.mock.calls.length, { timeout: 5_000 }).toBeGreaterThan(0)
    expect(devices.playsOn(video)).toBe(HEADPHONES.deviceId)
    // Chromium reports the lost one again once there is another
    devices.none = false
    context!.dispatchEvent(new Event('error'))
    await expect.poll(() => devices.playsOn(video)).toBe('')
    await expect.poll(() => context!.state).toBe('running')
    await plays(video)
  }, 60_000)

  it('is found gone when the row is pressed, in a browser that never said so', async () => {
    const devices = fakeDevices()
    const { openOutputs, press, texts, closed, video } = await mount()
    await openOutputs()
    await press('Kitchen Headphones')
    await closed()
    devices.unplug(HEADPHONES)
    await openOutputs()
    await expect.poll(texts).toEqual(['Sound output', 'System default✓', 'Desk Speakers'])
    expect(devices.playsOn(video)).toBe('')
  }, 60_000)

  it('names a device with a long name on one line of the menu', async () => {
    const devices = fakeDevices()
    devices.plugged = [LONG]
    const { openOutputs, openSettings, press, row, closed } = await mount()
    await openOutputs()
    await press(LONG.label)
    await closed()
    await openSettings()
    expect(row('Sound output')!.textContent).toBe('Sound output' + LONG.label)
    expect(row('Sound output')!.offsetHeight).toBe(row('Playback speed')!.offsetHeight)
    expect(row('Sound output')!.scrollWidth).toBeLessThanOrEqual(row('Sound output')!.clientWidth)
  }, 60_000)

  it('comes back on the default device when a switch fails, and says so', async () => {
    const devices = fakeDevices()
    const { openOutputs, press, texts, closed, video } = await mount()
    await routed(devices, video)
    await openOutputs()
    await press('Desk Speakers')
    await closed()
    await openOutputs()
    devices.broken = true
    await press('Kitchen Headphones')
    await expect.poll(texts)
      .toEqual(['Sound output', 'Could not switch. Try again.', 'System default✓', 'Kitchen Headphones', 'Desk Speakers'])
    expect(devices.playsOn(video)).toBe('')
    await expect.poll(() => devices.contexts[0]!.state).toBe('running')
    await plays(video)
  }, 60_000)

  it('is kept nowhere but in the page, and never named in a log', async () => {
    const written: unknown[] = []
    const watch = <T extends object>(target: T, ...names: (keyof T)[]) => {
      for (const name of names) {
        const native = target[name] as (...args: unknown[]) => unknown
        vi.spyOn(target, name as never).mockImplementation(function (this: unknown, ...args: unknown[]) {
          written.push(...args.map((arg) => arg instanceof Error ? `${arg.stack} ${arg.message} ${arg.cause}` : JSON.stringify(arg)))
          return native.apply(this, args)
        } as never)
      }
    }
    watch(Storage.prototype, 'setItem')
    watch(IDBObjectStore.prototype, 'put', 'add')
    watch(Cache.prototype, 'put')
    watch(history, 'pushState', 'replaceState')
    watch(console, 'log', 'info', 'debug', 'warn', 'error')
    const cookie = document.cookie
    const changes: PlayerSettings[] = []
    // the control: the watch sees what is written
    localStorage.setItem('sound-output-test', 'seen')
    localStorage.removeItem('sound-output-test')
    expect(written.join()).toContain('seen')

    const devices = fakeDevices()
    const { openOutputs, press, closed, texts, video, screen } = await mount({ onSettingsChange: (change: PlayerSettings) => changes.push(change) })
    await routed(devices, video)
    await openOutputs()
    await press('Kitchen Headphones')
    await closed()
    expect(devices.playsOn(video)).toBe(HEADPHONES.deviceId)
    await openOutputs()
    devices.broken = true
    await press('Desk Speakers')
    await expect.poll(texts).toContain('Could not switch. Try again.')
    // the control: the failure was logged
    expect(written.join()).toContain('The sound output could not be used')
    await screen.unmount()

    for (const secret of [HEADPHONES, SPEAKERS].flatMap(({ deviceId, label }) => [deviceId, label])) {
      expect(written.join()).not.toContain(secret)
      expect(JSON.stringify([changes, { ...localStorage }, { ...sessionStorage }])).not.toContain(secret)
    }
    expect(changes).toEqual([])
    expect(document.cookie).toBe(cookie)
  }, 60_000)

  it('is not offered by a browser that cannot switch, nor on an iPhone or iPad', async () => {
    const devices = fakeDevices()
    const offered = async (props?: Record<string, unknown>) => {
      const { openSettings, row, screen } = await mount(props)
      await openSettings()
      const shown = !!row('Sound output')
      await screen.unmount()
      return shown
    }
    expect(await offered()).toBe(true)
    const vendor = vi.spyOn(Navigator.prototype, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.')
    // Safari on a Mac never routes, which it says only once the context runs, and so needs no more than the element's
    const restore = withoutContextSinks()
    devices.held = true
    expect(await offered()).toBe(true)
    devices.held = false
    restore()
    const touch = vi.spyOn(Navigator.prototype, 'maxTouchPoints', 'get').mockReturnValue(5)
    expect(await offered()).toBe(false)
    vendor.mockRestore()
    touch.mockRestore()

    vi.mocked(HTMLMediaElement.prototype.setSinkId).mockRestore()
    const native = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'setSinkId')!
    Reflect.deleteProperty(HTMLMediaElement.prototype, 'setSinkId')
    try {
      expect(await offered()).toBe(false)
    } finally {
      Object.defineProperty(HTMLMediaElement.prototype, 'setSinkId', native)
    }
  }, 90_000)

  describe('in Firefox, where only an element that is not routed can be moved', () => {
    const firefox = () => {
      const devices = fakeDevices()
      const giveBack = withoutContextSinks()
      const pick = vi.fn<() => Promise<typeof HEADPHONES>>()
      Object.assign(navigator.mediaDevices, { selectAudioOutput: pick })
      restore = () => {
        giveBack()
        Reflect.deleteProperty(navigator.mediaDevices, 'selectAudioOutput')
      }
      return { devices, pick }
    }
    let restore = () => {}
    afterEach(() => restore())

    it('lets the viewer pick in Firefox\'s own list, during the press, and keeps the element from being routed', async () => {
      const { devices, pick } = firefox()
      let active = false
      pick.mockImplementation(async () => {
        active = navigator.userActivation.isActive
        return HEADPHONES
      })
      const { openOutputs, openSettings, press, texts, row, closed, video } = await mount({ normalizeVolume: false })
      await openOutputs()
      await expect.poll(texts).toEqual(['Sound output', 'System default', 'Kitchen Headphones✓'])
      expect(active).toBe(true)
      expect(devices.asked).not.toHaveBeenCalled()
      expect(devices.playsOn(video)).toBe(HEADPHONES.deviceId)

      await userEvent.keyboard('{Escape}')
      await expect.poll(() => row('Normalize volume')?.textContent).toBe('Normalize volumeUnavailable')
      expect(row('Sound')).toBeUndefined()
      pick.mockRejectedValue(new DOMException('dismissed', 'NotAllowedError'))
      await press('Sound output')
      await press('System default')
      await closed()
      expect(devices.playsOn(video)).toBe('')

      await openSettings()
      expect(row('Sound')).toBeTruthy()
      await press('Normalize volume')
      await routed(devices, video)
      expect(row('Sound output')).toBeUndefined()
      await plays(video)

      // routed for good, so not even with the normalizer off again, which goes on working whatever another player does
      await press('Normalize volume')
      await expect.poll(() => row('Normalize volume')?.getAttribute('aria-checked')).toBe('false')
      await chooseSoundOutput({ id: SPEAKERS.deviceId, label: SPEAKERS.label })
      await plays(video)
      expect(row('Sound output')).toBeUndefined()
      expect(row('Normalize volume')?.textContent).toBe('Normalize volume')
    }, 60_000)

    it('comes back on the default device once the picked one is unplugged, with another one picked before it', async () => {
      const { devices, pick } = firefox()
      // only what was picked is ever listed, behind a stand-in for the default, which has a name and no id
      const listed = [SPEAKERS, HEADPHONES]
      vi.mocked(navigator.mediaDevices.enumerateDevices).mockImplementation(async () =>
        [{ deviceId: '', label: 'Default output' }, ...listed.filter((device) => devices.plugged.includes(device))]
          .map((device) => ({ kind: 'audiooutput', groupId: '', toJSON: () => ({}), ...device })))
      const { openOutputs, press, texts, video, root } = await mount({ normalizeVolume: false })
      pick.mockResolvedValueOnce(SPEAKERS).mockResolvedValueOnce(HEADPHONES)
      await openOutputs()
      await expect.poll(texts).toEqual(['Sound output', 'System default', 'Desk Speakers✓'])
      await userEvent.click(root.querySelector('.popover .back')!)
      await press('Sound output')
      await expect.poll(texts).toEqual(['Sound output', 'System default', 'Kitchen Headphones✓'])

      navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
      await plays(video)
      expect(devices.playsOn(video)).toBe(HEADPHONES.deviceId)
      devices.unplug(HEADPHONES)
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
      await expect.poll(() => devices.playsOn(video)).toBe('')
      await expect.poll(texts).toEqual(['Sound output', 'System default✓'])
      await plays(video)
    }, 60_000)

    it('changes nothing for a viewer who picks none, and is not offered once the normalizer routes the element', async () => {
      const { devices, pick } = firefox()
      pick.mockRejectedValueOnce(new DOMException('dismissed', 'NotAllowedError'))
      const { openOutputs, press, texts, video, screen } = await mount({ normalizeVolume: false })
      await openOutputs()
      await expect.poll(() => pick.mock.calls.length).toBe(1)
      expect(texts()).toEqual(['Sound output', 'System default✓'])
      expect(devices.playsOn(video)).toBe('')
      await userEvent.keyboard('{Escape}')
      pick.mockRejectedValueOnce(new DOMException('no output', 'NotFoundError'))
      await press('Sound output')
      await expect.poll(texts).toEqual(['Sound output', 'System default✓', 'No other device found'])
      await screen.unmount()

      const normalized = await mount()
      await normalized.openSettings()
      expect(normalized.row('Normalize volume')).toBeTruthy()
      expect(normalized.row('Sound output')).toBeUndefined()

      const unrouted = await mount({ normalizerWorkletUrl: 'data:text/javascript,' })
      await unrouted.openSettings()
      await expect.poll(() => !!unrouted.row('Sound output')).toBe(true)
    }, 60_000)
  })
})

describe('a real switch of a routed player', () => {
  it('keeps it running, there and back', async () => {
    await userEvent.click(document.body)
    const { video, screen } = await mount()
    const handle = attachVolumeNormalizer(video, playerAssets.normalizerWorkletUrl)
    await handle.routed
    const context = handle.context as SinkContext
    for (const sink of [{ type: 'none' } as const, '']) {
      await context.setSinkId(sink)
      await expect.poll(() => context.state).toBe('running')
      await plays(video)
    }
    await screen.unmount()
    for (const element of added.splice(0)) element.remove()
  }, 60_000)
})
