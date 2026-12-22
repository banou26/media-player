import type { PlayerSettings } from '../../../src/lib/react/settings'

import { userEvent } from 'vitest/browser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'
import { createFakeRemoteMedia } from '../react/remote-media.fixture'
import recorderUrl from './recorder-worklet.js?url'

// thirty seconds of a stereo 440 Hz tone, which "Clearer voices" turns down by 3.4 dB and "Less bass" leaves alone
const TONE = '/loud-tone.mkv'
const VOICES_DB = -3.4

const httpSource = async (url = TONE) => {
  const head = await fetch(url, { method: 'HEAD' })
  const size = Number(head.headers.get('content-length'))
  if (!head.ok || !size) throw new Error('run `node scripts/fixture.mjs` to generate the test media')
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
 * Every AudioContext the player makes, the connections in it, and what reaches its destination, which nothing can be
 * read from: each connection to it is made to `heard` as well.
 */
const watchWebAudio = () => {
  const contexts: AudioContext[] = []
  const normalizers: unknown[] = []
  const heard = new Map<BaseAudioContext, GainNode>()
  const links: { from: AudioNode, to: AudioNode }[] = []
  let removedAt = 0
  const NativeContext = AudioContext
  vi.stubGlobal('AudioContext', class extends NativeContext {
    constructor(options?: AudioContextOptions) { super(options); contexts.push(this) }
  })
  const NativeWorklet = AudioWorkletNode
  vi.stubGlobal('AudioWorkletNode', class extends NativeWorklet {
    constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
      super(context, name, options)
      if (options?.processorOptions) normalizers.push(options.processorOptions.enabled)
    }
  })
  const { connect, disconnect } = AudioNode.prototype
  const tap = (context: BaseAudioContext) => heard.get(context) ?? heard.set(context, new GainNode(context)).get(context)!
  vi.spyOn(AudioNode.prototype, 'connect').mockImplementation(function (this: AudioNode, ...to: unknown[]) {
    const [node] = to as [AudioNode]
    links.push({ from: this, to: node })
    if (node === this.context.destination) Reflect.apply(connect, this, [tap(this.context)])
    return Reflect.apply(connect, this, to)
  } as typeof connect)
  vi.spyOn(AudioNode.prototype, 'disconnect').mockImplementation(function (this: AudioNode, ...to: unknown[]) {
    for (const link of links.filter(({ from, to: node }) => from === this && (!to.length || node === to[0]))) links.splice(links.indexOf(link), 1)
    removedAt = this.context.currentTime
    return Reflect.apply(disconnect, this, to)
  } as typeof disconnect)
  /** What the element's sound goes through, each connection once. */
  const graph = () => {
    const reached = new Set<AudioNode>(links.map(({ from }) => from).filter((node) => node instanceof MediaElementAudioSourceNode))
    for (const node of reached) for (const { from, to } of links) if (from === node) reached.add(to)
    const kind = (node: AudioNode) => Object.prototype.toString.call(node).slice(8, -1)
    return links.filter(({ from }) => reached.has(from)).map(({ from, to }) => `${kind(from)} to ${kind(to)}`)
  }
  /** Plays what reaches the destination into `node` too, without a trace in `graph`. */
  const listen = (context: AudioContext, node: AudioNode, input = 0) => { Reflect.apply(connect, tap(context), [node, 0, input]) }
  const silently = (context: AudioContext, node: AudioNode) => {
    const silent = new GainNode(context, { gain: 0 })
    Reflect.apply(connect, node, [silent])
    Reflect.apply(connect, silent, [context.destination])
  }
  return { contexts, normalizers, graph, listen, silently, removedAt: () => removedAt }
}
type WebAudio = ReturnType<typeof watchWebAudio>

/** The level of what the viewer hears, in dBFS. */
const meter = ({ contexts, listen, silently }: WebAudio) => {
  const context = contexts.at(-1)!
  const analyser = new AnalyserNode(context, { fftSize: 8192 })
  listen(context, analyser)
  silently(context, analyser)
  const data = new Float32Array(analyser.fftSize)
  const level = () => {
    analyser.getFloatTimeDomainData(data)
    return 10 * Math.log10(data.reduce((sum, value) => sum + value * value, 0) / data.length)
  }
  /** The level once the tone plays and nothing changes it any more. */
  const steady = async () => {
    let last = -Infinity
    await expect.poll(() => {
      const before = last
      last = level()
      return last > -40 && Math.abs(last - before) < 0.05
    }, { timeout: 10_000, interval: 200 }).toBe(true)
    return last
  }
  return { level, steady }
}

const added: Element[] = []
const mount = async (props: Record<string, unknown> = {}) => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  added.push(container)
  const player = async (more: Record<string, unknown> = {}, url?: string) =>
    <MediaPlayer {...await httpSource(url)} {...playerAssets} autoplay normalizeVolume={false} {...props} {...more} />
  const screen = await render(await player(), { container })
  const root = screen.container
  await expect.poll(() => root.querySelector('video')?.currentTime ?? 0, { timeout: 30_000 }).toBeGreaterThan(0.3)
  const video = root.querySelector('video')!
  const rows = () => [...root.querySelectorAll<HTMLElement>('.popover > div')]
  const row = (name: string) => rows().find(({ firstElementChild }) => firstElementChild?.textContent === name)
  const press = async (text: string) => {
    await expect.poll(() => !!row(text), { timeout: 5_000 }).toBe(true)
    await userEvent.click(row(text)!)
  }
  const openSettings = () => userEvent.click(root.querySelector('button.settings')!)
  const openSound = async () => { await openSettings(); await press('Sound') }
  const chosen = () => root.querySelector('.popover [aria-pressed="true"] .track-label')?.textContent
  return { screen, root, video, player, rows, row, press, openSettings, openSound, chosen }
}

const plays = async (video: HTMLVideoElement) => {
  const from = video.currentTime
  await expect.poll(() => video.currentTime - from, { timeout: 5_000 }).toBeGreaterThan(0.3)
}

describe('the sound presets in the player', () => {
  // a trusted click first, so neither the element nor an AudioContext is held back by autoplay rules
  beforeEach(async () => { await userEvent.click(document.body) })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    for (const element of added.splice(0)) element.remove()
  })

  it('are chosen on a page that stays open, heard at once, reported, and gone again without a trace', async () => {
    const audio = watchWebAudio()
    const changes: PlayerSettings[] = []
    const { rows, row, press, openSettings, chosen, video, root } = await mount({
      normalizeVolume: true, onSettingsChange: (change: PlayerSettings) => changes.push(change),
    })
    const plain = ['MediaElementAudioSourceNode to AudioWorkletNode', 'AudioWorkletNode to AudioDestinationNode']
    await expect.poll(audio.graph, { timeout: 10_000 }).toEqual(plain)
    const { level, steady } = meter(audio)

    await openSettings()
    await expect.poll(() => row('Sound')?.textContent).toBe('Sound')
    await press('Sound')
    await expect.poll(() => rows().map(({ textContent }) => textContent))
      .toEqual(['Sound', 'Original✓', 'Clearer voices', 'Less bass', 'Softer highs'])
    const before = await steady()
    await press('Clearer voices')
    await expect.poll(() => Math.abs(level() - before - VOICES_DB), { timeout: 3_000 }).toBeLessThan(0.5)
    expect(chosen()).toBe('Clearer voices')
    await press('Less bass')
    await expect.poll(() => Math.abs(level() - before), { timeout: 3_000 }).toBeLessThan(0.5)
    expect(chosen()).toBe('Less bass')
    expect(audio.graph().length).toBeGreaterThan(plain.length)

    await userEvent.click(root.querySelector('.popover .back')!)
    await expect.poll(() => row('Sound')?.textContent).toBe('SoundLess bass')
    await press('Sound')
    await press('Original')
    await expect.poll(audio.graph).toEqual(plain)
    expect(changes).toEqual([{ soundPreset: 'clearerVoices' }, { soundPreset: 'lessBass' }, { soundPreset: null }])
    expect(audio.contexts.length).toBe(1)
    await plays(video)
  }, 60_000)

  it('can be chosen from the keyboard', async () => {
    const changes: PlayerSettings[] = []
    const { root, row, chosen } = await mount({ onSettingsChange: (change: PlayerSettings) => changes.push(change) })
    const tabTo = async (find: () => Element | null | undefined) => {
      for (let step = 0; step < 40 && document.activeElement !== find(); step++) await userEvent.tab()
      expect(document.activeElement).toBe(find())
    }
    await tabTo(() => root.querySelector('button.settings'))
    await userEvent.keyboard('{Enter}')
    await expect.poll(() => !!row('Sound')).toBe(true)
    await tabTo(() => row('Sound'))
    await userEvent.keyboard('{Enter}')
    await expect.poll(() => !!row('Softer highs')).toBe(true)
    await tabTo(() => row('Softer highs'))
    await userEvent.keyboard(' ')
    await expect.poll(chosen).toBe('Softer highs')
    expect(changes).toEqual([{ soundPreset: 'softerHighs' }])
    await userEvent.keyboard('{Escape}')
    await expect.poll(() => row('Sound')?.textContent).toBe('SoundSofter highs')
  }, 60_000)

  it('need no normalizer, which stays out of it, and survive a pause, a seek and the next file', async () => {
    const audio = watchWebAudio()
    const { screen, video, player, openSound, press } = await mount()
    expect(audio.contexts).toEqual([])
    await openSound()
    await press('Less bass')
    await expect.poll(audio.graph, { timeout: 10_000 }).toContain('BiquadFilterNode to GainNode')
    expect(audio.normalizers).toEqual([false])
    const { level, steady } = meter(audio)
    const plain = await steady()
    await press('Clearer voices')
    const voices = () => expect.poll(() => Math.abs(level() - plain - VOICES_DB), { timeout: 5_000 }).toBeLessThan(0.5)
    await voices()

    video.pause()
    await expect.poll(() => audio.contexts[0]!.state).toBe('suspended')
    await video.play()
    await expect.poll(() => audio.contexts[0]!.state).toBe('running')
    await plays(video)
    await voices()

    // chosen while paused, which fades over once it plays again, however long that takes
    const branches = audio.graph().length
    video.pause()
    await expect.poll(() => audio.contexts[0]!.state).toBe('suspended')
    const paused = audio.contexts[0]!.currentTime
    await press('Less bass')
    await expect.poll(() => audio.graph().length).toBeGreaterThan(branches)
    await video.play()
    await expect.poll(() => audio.graph().length).toBeLessThan(branches + 1)
    expect(audio.removedAt() - paused).toBeGreaterThanOrEqual(0.2)
    await expect.poll(() => Math.abs(level() - plain), { timeout: 5_000 }).toBeLessThan(0.5)
    await press('Clearer voices')
    await voices()

    video.currentTime = 20
    await expect.poll(() => video.seeking).toBe(false)
    await plays(video)
    await voices()

    const { src } = video
    await screen.rerender(await player({}, '/short-gop-tone.mkv'))
    await expect.poll(() => video.src !== src && video.currentTime > 0.5 && !video.paused, { timeout: 30_000 }).toBe(true)
    await voices()
    expect(audio.contexts.length).toBe(1)
  }, 90_000)

  it('start as they were kept, follow a change made elsewhere, and close their context with the player', async () => {
    const audio = watchWebAudio()
    const { screen, player, openSettings, row, video } = await mount({ settings: { soundPreset: 'clearerVoices' } })
    await expect.poll(audio.graph, { timeout: 10_000 }).toContain('BiquadFilterNode to GainNode')
    const { level, steady } = meter(audio)
    await openSettings()
    await expect.poll(() => row('Sound')?.textContent).toBe('SoundClearer voices')
    const voices = await steady()

    // one this version does not know, as a newer player could have kept it
    await screen.rerender(await player({ settings: { soundPreset: 'moreBass' } }))
    await expect.poll(() => row('Sound')?.textContent).toBe('Sound')
    await expect.poll(() => Math.abs(level() - voices + VOICES_DB), { timeout: 3_000 }).toBeLessThan(0.5)
    await plays(video)

    await screen.unmount()
    await expect.poll(() => audio.contexts.map(({ state }) => state)).toEqual(['closed'])
  }, 60_000)

  it('fade in the player too, in the middle of the tone', async () => {
    const audio = watchWebAudio()
    const { openSound, press } = await mount()
    await openSound()
    await press('Less bass')
    await expect.poll(audio.graph, { timeout: 10_000 }).toContain('BiquadFilterNode to GainNode')
    const context = audio.contexts[0]!
    await context.audioWorklet.addModule(recorderUrl)
    const recorder = new AudioWorkletNode(context, 'test-recorder', { numberOfInputs: 2, numberOfOutputs: 1 })
    const recorded: Float32Array[] = []
    recorder.port.onmessage = ({ data }) => recorded.push(...data.first)
    // the 440 Hz tone and its AAC noise are far under this band, a click is not
    let above: AudioNode = new BiquadFilterNode(context, { type: 'highpass', frequency: 6000, Q: -3 })
    audio.listen(context, above)
    const seconds = () => recorded.length * 128 / context.sampleRate
    for (let order = 0; order < 2; order++) {
      const next = new BiquadFilterNode(context, { type: 'highpass', frequency: 6000, Q: -3 })
      above.connect(next)
      above = next
    }
    above.connect(recorder, 0, 0)
    above.connect(recorder, 0, 1)
    audio.silently(context, recorder)
    await expect.poll(seconds, { timeout: 5_000 }).toBeGreaterThan(0.5)
    recorded.length = 0
    for (const preset of ['Clearer voices', 'Original', 'Softer highs', 'Clearer voices', 'Less bass', 'Original']) {
      const from = seconds()
      await press(preset)
      await expect.poll(() => seconds() - from, { timeout: 5_000 }).toBeGreaterThan(0.3)
    }
    const peak = Math.max(...recorded.map((quantum) => quantum.reduce((highest, value) => Math.max(highest, Math.abs(value)), 0)))
    expect(20 * Math.log10(peak)).toBeLessThan(-60)

    // the control: this recording holds a click when there is one
    recorded.length = 0
    const step = new ConstantSourceNode(context, { offset: 0.1 })
    step.connect(context.destination)
    step.start()
    await expect.poll(seconds, { timeout: 5_000 }).toBeGreaterThan(0.3)
    const click = Math.max(...recorded.map((quantum) => quantum.reduce((highest, value) => Math.max(highest, Math.abs(value)), 0)))
    expect(20 * Math.log10(click)).toBeGreaterThan(-40)
  }, 60_000)

  it('are not offered without the worklet, for a media of another page, or in WebKit, which builds nothing for one', async () => {
    const { contexts } = watchWebAudio()
    const unwired = await mount({ normalizerWorkletUrl: undefined, settings: { soundPreset: 'lessBass' } })
    await unwired.openSettings()
    await expect.poll(() => !!unwired.row('Playback speed')).toBe(true)
    expect(unwired.row('Sound')).toBeUndefined()
    await unwired.screen.unmount()

    const container = document.createElement('div')
    document.body.append(container)
    added.push(container)
    const remote = await render(<MediaPlayer media={createFakeRemoteMedia()} settings={{ soundPreset: 'lessBass' }} />, { container })
    await expect.poll(() => !!container.querySelector('button.settings')).toBe(true)
    container.querySelector<HTMLElement>('button.settings')!.click()
    await expect.poll(() => container.querySelectorAll('.popover > div').length).toBeGreaterThan(0)
    expect([...container.querySelectorAll('.popover > div')].some(({ textContent }) => textContent?.startsWith('Sound'))).toBe(false)
    await remote.unmount()

    vi.spyOn(Navigator.prototype, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.')
    const webkit = await mount({ settings: { soundPreset: 'lessBass' } })
    await webkit.openSettings()
    await expect.poll(() => webkit.row('Normalize volume')?.textContent).toBe('Normalize volume')
    expect(webkit.row('Sound')).toBeUndefined()
    expect(contexts).toEqual([])
  }, 60_000)
})
