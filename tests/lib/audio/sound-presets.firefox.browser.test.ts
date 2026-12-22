import { userEvent } from 'vite-plus/test/browser'
import { expect, it } from 'vite-plus/test'

import { createSoundPresets, SOUND_PRESETS } from '../../../src/lib/audio/sound-presets'
import recorderUrl from './recorder-worklet.js?url'

const firefox = navigator.userAgent.includes('Firefox')

/**
 * In a context that plays on, Firefox has made some of the sound past `currentTime` already, and a fade that starts there
 * jumps: 7 of 24 changes clicked, at up to -28 dBFS, and with the head start none was over -80 (Firefox 153, 2026-12-22).
 * A tone rather than the player, whose element drops out by itself there on a busy machine, at -15 dBFS.
 */
it('changes the sound without a click while it plays', async ({ skip }) => {
  await userEvent.click(document.body)
  const context = new AudioContext()
  await Promise.race([context.resume(), new Promise((resolve) => setTimeout(resolve, 5_000))])
  skip(firefox && context.state !== 'running', 'Firefox runs no AudioContext without a sound card')
  await context.audioWorklet.addModule(recorderUrl)

  // what the presets send to the destination, of which only what is above 6 kHz is recorded: a click, and not the tone
  const heard = new GainNode(context)
  const speakers = context.destination
  Object.defineProperty(context, 'destination', { value: heard })
  const recorder = new AudioWorkletNode(context, 'test-recorder', { numberOfInputs: 2, numberOfOutputs: 1 })
  const above = [0, 1, 2].map(() => new BiquadFilterNode(context, { type: 'highpass', frequency: 6000, Q: -3 }))
  const last = above.reduce<AudioNode>((from, to) => from.connect(to), heard)
  for (const input of [0, 1]) last.connect(recorder, 0, input)
  recorder.connect(new GainNode(context, { gain: 0 })).connect(speakers)

  let peak = 0
  let quanta = 0
  recorder.port.onmessage = ({ data }) => {
    quanta += data.first.length
    for (const quantum of data.first as Float32Array[]) for (const value of quantum) peak = Math.max(peak, Math.abs(value))
  }
  const listen = async (seconds: number) => {
    const until = quanta + seconds * context.sampleRate / 128
    await expect.poll(() => quanta, { timeout: 10_000, interval: 20 }).toBeGreaterThan(until)
    const loudest = 20 * Math.log10(peak)
    peak = 0
    return loudest
  }

  const tone = new OscillatorNode(context, { frequency: 440 })
  const input = new GainNode(context, { gain: 0.5 })
  tone.connect(input).connect(heard)
  tone.start()
  await listen(0.5)
  const choose = createSoundPresets(context, input)
  for (let change = 0; change < 16; change++) {
    const preset = [...SOUND_PRESETS, null][change % 4]!
    choose(preset)
    expect(await listen(0.25), `${preset}, change ${change}`).toBeLessThan(-60)
  }

  // the control: a click is heard here
  const step = new ConstantSourceNode(context, { offset: 0.1 })
  step.connect(heard)
  step.start()
  expect(await listen(0.25)).toBeGreaterThan(-40)
  await context.close()
}, 60_000)
