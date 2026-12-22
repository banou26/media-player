import type { SoundPreset } from '../../../src/lib/audio/sound-presets'

import { describe, expect, it } from 'vite-plus/test'

import { createSoundPresets, SOUND_PRESETS } from '../../../src/lib/audio/sound-presets'
import { createVolumeNormalizerNode } from '../../../src/lib/audio/volume-normalizer'
import { normalizerWorkletUrl } from '../../../src/asset-urls'

const RATE = 48000
const FREQUENCIES = [50, 100, 200, 500, 1000, 3000, 6000, 10000]
// computed from the Web Audio spec's own filter formulas, apart from the browser's filters
const RESPONSE: Record<SoundPreset, number[]> = {
  clearerVoices: [-16.61, -8.18, -6.01, -3.00, -0.38, 0, 0, 0],
  lessBass: [-11.54, -7.84, -1.67, -0.05, 0, 0, 0, 0],
  softerHighs: [0, 0, -0.01, -0.05, -0.22, -2.65, -4.51, -6.66],
}

type Change = [at: number, preset: SoundPreset | null]
// Firefox cannot hold a render to make a change in the middle of it
const holds = 'suspend' in OfflineAudioContext.prototype

/** A tone faded in over its first 100 ms, since the start of a tone cut off by a filter overshoots on its own. */
const tone = (frequency: number, gain: number, seconds = 1) => Float32Array.from({ length: seconds * RATE }, (_, index) => {
  const fade = Math.min(1, index / (0.1 * RATE))
  return gain * fade * fade * (3 - 2 * fade) * Math.sin(2 * Math.PI * frequency * index / RATE)
})

/**
 * What the viewer hears of `input`, and what the normalizer gave the presets, with a preset chosen at each time. In a
 * film with more than two `channels` it is the centre one.
 */
const play = async (input: Float32Array<ArrayBuffer>, changes: Change[] = [], normalize = false, channels = 1) => {
  const context = new OfflineAudioContext({ numberOfChannels: Math.min(channels, 2), length: input.length, sampleRate: RATE })
  const buffer = new AudioBuffer({ numberOfChannels: channels, length: input.length, sampleRate: RATE })
  buffer.copyToChannel(input, channels > 2 ? 2 : 0)
  const source = new AudioBufferSourceNode(context, { buffer })
  const normalizer = await createVolumeNormalizerNode(context, normalizerWorkletUrl, { enabled: normalize })
  source.connect(normalizer).connect(context.destination)
  const choose = createSoundPresets(context, normalizer)
  for (const [at, preset] of changes) {
    if (at) void context.suspend(at).then(() => { choose(preset); return context.resume() })
    else choose(preset)
  }
  source.start()
  return (await context.startRendering()).getChannelData(0)
}

const level = (signal: Float32Array, from = 0.5, to = 0.9) => {
  const part = signal.subarray(from * RATE, to * RATE)
  return 10 * Math.log10(part.reduce((sum, value) => sum + value * value, 0) / part.length)
}
const peak = (signal: Float32Array) => signal.reduce((highest, value) => Math.max(highest, Math.abs(value)), 0)
const decibels = (value: number) => 20 * Math.log10(value)

/** The loudest sample of what is above 6 kHz, where a click is heard and a low tone has nothing. */
const clicks = async (signal: Float32Array<ArrayBuffer>) => {
  const context = new OfflineAudioContext({ numberOfChannels: 1, length: signal.length, sampleRate: RATE })
  const buffer = new AudioBuffer({ numberOfChannels: 1, length: signal.length, sampleRate: RATE })
  buffer.copyToChannel(signal, 0)
  const source = new AudioBufferSourceNode(context, { buffer })
  let last: AudioNode = source
  // an eighth order Butterworth, whose sections take their Q in dB
  for (const q of [0.5098, 0.6013, 0.9, 2.5629]) {
    last = last.connect(new BiquadFilterNode(context, { type: 'highpass', frequency: 6000, Q: decibels(q) }))
  }
  last.connect(context.destination)
  source.start()
  return decibels(peak((await context.startRendering()).getChannelData(0).subarray(0.15 * RATE)))
}

describe('the sound presets', () => {
  it.each(SOUND_PRESETS)('%s turns each frequency down as far as it should, with the normalizer on and off', async (preset) => {
    for (const normalize of [false, true]) {
      const measured = await Promise.all(FREQUENCIES.map(async (frequency) => {
        const input = tone(frequency, 0.5)
        return level(await play(input, [[0, preset]], normalize)) - level(await play(input, [], normalize))
      }))
      for (const [index, expected] of RESPONSE[preset].entries()) {
        expect(Math.abs(measured[index]! - expected), `${FREQUENCIES[index]} Hz is ${measured[index]!.toFixed(2)} dB`).toBeLessThan(0.2)
      }
    }
  })

  it.runIf(holds)('leave the sound as it is, sample for sample, before one is chosen and after going back to none', async () => {
    const input = tone(100, 0.5)
    const plain = await play(input)
    expect(level(plain)).toBeGreaterThan(-10)
    expect(await play(input, [[0, null]])).toEqual(plain)
    const back = await play(input, [[0.1, 'clearerVoices'], [0.4, null]])
    // the control: the preset was heard in between
    expect(level(back, 0.3, 0.4) - level(plain, 0.3, 0.4)).toBeLessThan(-7)
    expect(back.subarray(0.8 * RATE)).toEqual(plain.subarray(0.8 * RATE))
  })

  it.each([3, 5, 6, 8])('keep the voices of a film with %i channels', async (channels) => {
    const input = tone(1000, 0.5)
    // 3 dB down in each of two speakers
    expect(Math.abs(level(await play(input, [[0, 'lessBass']], false, channels)) - level(input) + 3.01)).toBeLessThan(0.1)
  })

  it.each(SOUND_PRESETS)('%s does not clip a full scale tone', async (preset) => {
    for (const frequency of FREQUENCIES) {
      const heard = peak(await play(tone(frequency, 1), [[0, preset]]))
      expect(heard, `${frequency} Hz`).toBeGreaterThan(0.1)
      expect(heard, `${frequency} Hz`).toBeLessThanOrEqual(1)
    }
  })

  it.runIf(holds)('fade from one to another in the middle of a tone, with no click, one chosen during a fade too', async () => {
    const input = tone(60, 0.5)
    // the control: this meter hears a click, the tone cut off at its peak
    expect(await clicks(input.map((value, index) => index < 0.5042 * RATE ? value : 0))).toBeGreaterThan(-30)
    expect(await clicks(input)).toBeLessThan(-100)
    const changes: Change[][] = [
      ...SOUND_PRESETS.map((preset): Change[] => [[0.3, preset], [0.6, null]]),
      [[0.3, 'clearerVoices'], [0.4, 'lessBass'], [0.5, 'softerHighs'], [0.6, 'clearerVoices']],
      [[0.3, 'lessBass'], [0.31, 'clearerVoices'], [0.32, null], [0.33, 'lessBass'], [0.34, null]],
    ]
    for (const change of changes) expect(await clicks(await play(input, change)), JSON.stringify(change)).toBeLessThan(-60)
  })
})
