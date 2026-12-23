import type { SoundPreset } from './sound-presets'

import { createMediaElementSource } from '@banou/ponyfill/web-audio'

import { forget } from '../engine/autoplay'
import { createSoundPresets } from './sound-presets'

/**
 * The worklet's processorOptions, read once when the node is made: `enabled` false starts it bypassed, and
 * `inputGainDb` is the gain already applied upstream (the element's volume), which loudness is judged without.
 */
export type VolumeNormalizerOptions = {
  enabled?: boolean
  inputGainDb?: number
}

/** The worklet at `workletUrl`, as a node. A context takes the module once: make a node per context. */
export const createVolumeNormalizerNode = async (
  context: BaseAudioContext,
  workletUrl: string,
  options: VolumeNormalizerOptions = {},
) => {
  await context.audioWorklet.addModule(workletUrl)
  return new AudioWorkletNode(context, 'banou-volume-normalizer', {
    // With one input, one output and no outputChannelCount, the output follows the input's channels, up to the six
    // that Web Audio can mix down for the speakers: of 7.1 it would play the first two alone, without the voices.
    channelCount: 6,
    channelCountMode: 'clamped-max',
    processorOptions: options,
  })
}

// Chromium alone has these
type SinkContext = AudioContext & { setSinkId?: (id: string) => Promise<void> }
type SinkOptions = AudioContextOptions & { sinkId?: string }

/** What an element is routed with, each of which can be changed later. */
type SoundRoute = {
  /** The normalizer, on unless this is false. */
  enabled?: boolean
  preset?: SoundPreset | null
  /** The id of the output it plays on, the system's default without one. */
  output?: string
}

export type VolumeNormalizer = {
  context: AudioContext
  /** Settles once the element is routed, which waits for the context to run. Rejects if it never can be. */
  routed: Promise<AudioWorkletNode>
  /** Engage or bypass. A routed element stays routed: it cannot be handed back. */
  setEnabled: (enabled: boolean) => void
  setPreset: (preset: SoundPreset | null) => void
  /** Plays on the output `id`, the system's default for an empty one. */
  setOutput: (id: string) => Promise<void>
  /**
   * For an element going away. One still in the document has its context suspended, and attaching it again resumes
   * it. One out of the document is gone for good, so its context is closed.
   */
  release: () => void
}

const attached = new WeakMap<HTMLMediaElement, VolumeNormalizer & { wake: () => void }>()

const running = (context: AudioContext) => new Promise<void>((resolve, reject) => {
  const check = () => {
    if (context.state !== 'running' && context.state !== 'closed') return
    context.removeEventListener('statechange', check)
    if (context.state === 'running') resolve()
    else reject(new DOMException('The AudioContext closed before it ran', 'InvalidStateError'))
  }
  context.addEventListener('statechange', check)
  check()
})

/**
 * Routes `element` through the normalizer and the sound presets, once for its whole life, and returns the same handle
 * on every later call. Measured 2026-10-11 in Chrome 153, Firefox 151 and WebKit 26.5:
 *
 * - An element routed into a context that autoplay rules hold suspended goes silent (Firefox, WebKit) or stops
 *   advancing (Chrome). So nothing is routed until the context runs; until then the element plays as it always did,
 *   and the next pointerdown, pointerup or keydown resumes the context.
 * - Chrome and WebKit refuse a second source for one element, and Chrome stops a playing element whose context is
 *   closed, so the context is closed only once the element has left the document, and off is a bypass in the same
 *   graph.
 * - Chrome and Firefox apply the element's volume before the graph, so the worklet is told the volume and judges
 *   loudness without it: otherwise a viewer at 25% would read as a quiet episode and nothing would be cut.
 * - WebKit loses the volume and mute once routed, so `@banou/ponyfill` refuses it and `routed` rejects with a
 *   `NotSupportedError` before the element is touched. That refusal comes once the context runs, the moment routing
 *   would happen: telling WebKit apart any earlier would take sniffing here.
 * - It plays in stereo on 5.1 speakers too, since `maxChannelCount` does not tell them from an audio interface: Chromium
 *   on macOS counts all outputs of one, and would send the voices of 5.1 to the third (its source, 2026-12-23).
 */
export const attachVolumeNormalizer = (
  element: HTMLMediaElement,
  workletUrl: string,
  { enabled = true, preset = null, output }: SoundRoute = {},
): VolumeNormalizer => {
  const existing = attached.get(element)
  if (existing) {
    existing.wake()
    return existing
  }

  // routing drops the output the element itself was set to
  const context: SinkContext = new AudioContext(output ? { sinkId: output } as SinkOptions : undefined)
  let node: AudioWorkletNode | undefined
  let choosePreset: ReturnType<typeof createSoundPresets> | undefined
  let released = false
  // paused, so `follow` keeps the context suspended rather than resuming it
  let held = false
  const inputGainDb = () => 20 * Math.log10(Math.max(element.volume, 1e-6))

  const document = element.ownerDocument
  const resume = () => { if (context.state === 'suspended') context.resume().catch(() => {}) }
  const listen = (on: boolean) => {
    // a mouse activates on pointerdown, a touch or a pen only on pointerup
    for (const type of ['pointerdown', 'pointerup', 'keydown']) {
      if (on) document.addEventListener(type, resume, true)
      else document.removeEventListener(type, resume, true)
    }
  }
  const follow = () => {
    if (held && context.state === 'running') context.suspend().catch(() => {})
    const suspended = !released && !held && context.state === 'suspended'
    listen(suspended)
    // Suspended by something else once routed: Chrome freezes the element and Firefox plays it silent until the
    // context runs, and the page's activation already allows a resume.
    if (suspended && node) resume()
  }
  context.addEventListener('statechange', follow)
  follow()

  const routed = (async () => {
    const created = await createVolumeNormalizerNode(context, workletUrl, { enabled, inputGainDb: inputGainDb() })
    await running(context)
    const source = createMediaElementSource(context, element)
    // from here on it has no sound but through this context, which ends with its player
    forget(element)
    created.port.postMessage({ enabled, inputGainDb: inputGainDb() })
    source.connect(created).connect(context.destination)
    choosePreset = createSoundPresets(context, created)
    choosePreset(preset)
    element.addEventListener('volumechange', () => created.port.postMessage({ inputGainDb: inputGainDb() }))
    // the live detector describes where the playhead was, and a new file owes nothing to the last one's level
    element.addEventListener('seeking', () => created.port.postMessage({ reset: 'seek' }))
    element.addEventListener('emptied', () => created.port.postMessage({ reset: 'source' }))
    // Paused, a running context wakes the audio threads 390 to 620 times a second and a suspended one 20 to 30 (Chrome
    // 156, 2026-11-17), while Firefox 157 wakes about 700 times a second either way. Resumed by play, the sound flows
    // on within 45 ms in Chrome 156 and 80 ms in Firefox 157.
    element.addEventListener('pause', () => {
      held = true
      if (context.state === 'running') context.suspend().catch(() => {})
    })
    element.addEventListener('play', () => {
      held = false
      resume()
    })
    node = created
    return created
  })()
  routed.catch(() => {
    released = true
    listen(false)
    // never routed, so closing it cannot touch the element
    context.close().catch(() => {})
  })

  const handle = {
    context,
    routed,
    setEnabled: (value: boolean) => {
      enabled = value
      node?.port.postMessage({ enabled })
    },
    setPreset: (value: SoundPreset | null) => {
      preset = value
      choosePreset?.(preset)
    },
    setOutput: async (id: string) => {
      // Chromium aborts the element's own switch when it is routed in the middle of it
      if (!node) await element.setSinkId(id).catch((error) => { if (!node) throw error })
      if (context.state === 'closed') return
      await context.setSinkId?.(id)
      // Chromium suspends a context whose output is gone, and leaves it so once it has another
      follow()
    },
    release: () => {
      released = true
      listen(false)
      // Chrome keeps a context that is not closed alive, with its worklet node, for the life of the page
      if (!element.isConnected) {
        attached.delete(element)
        context.removeEventListener('statechange', follow)
        context.close().catch(() => {})
      } else if (context.state === 'running') context.suspend().catch(() => {})
    },
    wake: () => {
      if (context.state === 'closed') return
      released = false
      resume()
      follow()
    },
  }
  attached.set(element, handle)
  return handle
}

/** Plays `element` on the output `id`, the system's default for an empty one, whichever way its sound goes now. */
export const setSoundOutput = (element: HTMLMediaElement, id: string) =>
  attached.get(element)?.setOutput(id) ?? element.setSinkId(id)
