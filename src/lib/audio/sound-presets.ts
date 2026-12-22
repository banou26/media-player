/** A change the viewer can make to the sound. */
export type SoundPreset = 'clearerVoices' | 'lessBass' | 'softerHighs'

// Cuts only, since a boost needs all of the sound turned down to make room for it. A highpass takes its Q in dB.
const FILTERS: Record<SoundPreset, BiquadFilterOptions[]> = {
  clearerVoices: [{ type: 'highpass', frequency: 90, Q: -3.0103 }, { type: 'lowshelf', frequency: 500, gain: -6 }],
  lessBass: [{ type: 'lowshelf', frequency: 120, gain: -12 }],
  softerHighs: [{ type: 'peaking', frequency: 3500, Q: 1, gain: -2.5 }, { type: 'highshelf', frequency: 6000, gain: -7 }],
}

export const SOUND_PRESETS = Object.keys(FILTERS) as SoundPreset[]

// In seconds: a fade's time constant, and when -116 dB of it is left. The head start is for Firefox, where the sound is
// past `currentTime` already: a fade that starts then jumps to where it should be by now, a click of up to -20 dBFS
// (Firefox 153, 2026-12-22).
const FADE = 0.015
const FADED = 0.2
const HEAD_START = 0.1

/**
 * Puts the sound `input` sends to the context's destination through a preset, or through none.
 *
 * That connection is never touched. A preset plays beside it, and one more branch takes away as much of the plain sound
 * as the presets bring, all on one time constant, so any change is a fade, one made during another too. Faded branches
 * are taken out again, which leaves the graph without a preset exactly as it was.
 */
export const createSoundPresets = (context: BaseAudioContext, input: AudioNode) => {
  const branches = new Map<SoundPreset | 'plain', { first: AudioNode, gain: GainNode }>()
  let chosen: SoundPreset | null = null
  let clock: ConstantSourceNode | undefined

  const level = (name: SoundPreset | 'plain') => name === chosen ? 1 : chosen && name === 'plain' ? -1 : 0

  const add = (name: SoundPreset | 'plain') => {
    if (branches.has(name)) return
    const gain = new GainNode(context, { gain: 0 })
    const filters = name === 'plain' ? [] : FILTERS[name].map((options) => new BiquadFilterNode(context, options))
    const nodes = [...filters, gain]
    nodes.reduce((from, to) => from.connect(to), input).connect(context.destination)
    branches.set(name, { first: nodes[0]!, gain })
  }

  const removeFaded = () => {
    for (const [name, { first, gain }] of branches) {
      if (level(name)) continue
      input.disconnect(first)
      gain.disconnect()
      branches.delete(name)
    }
  }

  return (preset: SoundPreset | null) => {
    if (preset === chosen) return
    chosen = preset
    if (chosen) {
      add('plain')
      add(chosen)
    }
    const start = context.currentTime + HEAD_START
    for (const [name, { gain }] of branches) gain.gain.setTargetAtTime(level(name), start, FADE)
    // timed by the context, whose clock stands still while the player is paused
    if (clock) clock.onended = null
    clock = new ConstantSourceNode(context)
    clock.onended = removeFaded
    clock.start()
    clock.stop(start + FADED)
  }
}
