import { isAppleTouch } from '../engine/playback'
import { setSoundOutput } from './volume-normalizer'

/** Speakers or headphones, as the browser names them. They tell who someone is, so neither is for storing or logging. */
export type SoundOutput = { id: string, label: string }

type OutputDevices = MediaDevices & { selectAudioOutput?: () => Promise<MediaDeviceInfo> }

// for as long as the page lives, over every file it plays, and kept nowhere else
let chosen: SoundOutput | null = null
const listeners = new Set<() => void>()
const elements = new Set<HTMLMediaElement>()

const outputs = async () => (await navigator.mediaDevices.enumerateDevices()).filter(({ kind }) => kind === 'audiooutput')

const keep = (output: SoundOutput | null) => {
  chosen = output
  if (output) navigator.mediaDevices.addEventListener('devicechange', leaveLost)
  else navigator.mediaDevices.removeEventListener('devicechange', leaveLost)
  for (const listener of listeners) listener()
}

const play = (output: SoundOutput | null) =>
  Promise.all([...elements].map((element) => setSoundOutput(element, output?.id ?? '')))

/** null is the system's default output. */
export const chosenSoundOutput = () => chosen

export const subscribeSoundOutput = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * Plays every player of the page on `output`, or on the system's default for null, which is also where the sound goes
 * when this fails. Safari only allows it in the viewer's own press.
 */
export const chooseSoundOutput = async (output: SoundOutput | null) => {
  try {
    await play(output)
    keep(output)
  } catch {
    keep(null)
    await play(null).catch(() => {})
    // the browser's own error names the device, and this one may be logged
    throw new Error('The sound output could not be used')
  }
}

const leaveLost = async () => {
  const found = await outputs()
  // One entry without an id is a browser that hides them again, which says nothing about the one in use. Beside others
  // it is Firefox's stand-in for the default.
  if (!chosen || found.length === 1 && !found[0]!.deviceId || found.some(({ deviceId }) => deviceId === chosen?.id)) return
  await chooseSoundOutput(null).catch(() => {})
}

/** Plays `element` on the chosen output, now and after each change, until the function it returns is called. */
export const followSoundOutput = (element: HTMLMediaElement) => {
  elements.add(element)
  // one that another player had before may still be on the output of that time
  if (chosen || element.sinkId) setSoundOutput(element, chosen?.id ?? '').catch(() => chooseSoundOutput(null)).catch(() => {})
  return () => { elements.delete(element) }
}

/** Whether a routed element can change output, which in Firefox and Safari only one that is not routed can. */
export const canSwitchRouted = () => 'setSinkId' in AudioContext.prototype

/** Whether this browser can change the output of an element. An iPhone or iPad claims to and changes nothing. */
export const canSwitchOutput = () => 'setSinkId' in HTMLMediaElement.prototype && !isAppleTouch()

/**
 * Whether the viewer can be asked for the outputs, which the page around a frame may not allow. Firefox then refuses an
 * element even the default output, and the others call the microphone denied, as they do once the viewer has blocked it.
 */
export const canFindOutputs = async () => {
  const devices: OutputDevices = navigator.mediaDevices
  if (devices.selectAudioOutput) return new Audio().setSinkId('').then(() => true, () => false)
  return (await navigator.permissions.query({ name: 'microphone' })).state !== 'denied'
}

/**
 * The outputs besides the system's default, asking the viewer when the browser names none before that: for the
 * microphone, which is let go at once, or in Firefox for the output itself, which is then chosen and the only one known.
 */
export const findSoundOutputs = async (): Promise<SoundOutput[] | undefined> => {
  const devices: OutputDevices = navigator.mediaDevices
  if (devices.selectAudioOutput) {
    return devices.selectAudioOutput()
      .then(({ deviceId, label }) => chooseSoundOutput({ id: deviceId, label }))
      .then(() => undefined, ({ name }) => name === 'NotFoundError' ? [] : undefined)
  }
  let found = await outputs()
  if (!found.some(({ label }) => label)) {
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    const microphone = await devices.getUserMedia({ audio })
    try {
      found = await outputs()
    } finally {
      for (const track of microphone.getTracks()) track.stop()
    }
  }
  // Chromium on Linux does not say when a device goes
  await leaveLost()
  return found
    .filter(({ deviceId, label }) => label && !['', 'default', 'communications'].includes(deviceId))
    .map(({ deviceId, label }) => ({ id: deviceId, label }))
}
