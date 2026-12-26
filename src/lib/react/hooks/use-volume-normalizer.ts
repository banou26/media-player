import type { VolumeNormalizer } from '../../audio/volume-normalizer'
import type { SoundPreset } from '../../audio/sound-presets'
import type { LoudnessSource } from '../../audio/loudness-analysis'
import type { PlaybackTap } from '../../audio/playback-tap'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { attachVolumeNormalizer } from '../../audio/volume-normalizer'
import { canSwitchRouted, chooseSoundOutput, chosenSoundOutput, subscribeSoundOutput } from '../../audio/sound-output'
import { startLoudnessAnalysis } from '../../audio/loudness-analysis'
import { isAppleWebKit } from '../../utils/apple'

// Out here, since a context can outlive its player and would keep what a listener made in the hook can see. One that is
// on the default output already, with an empty `sinkId`, has nowhere else to go.
const leaveLostOutput = ({ currentTarget }: Event) => {
  if ((currentTarget as AudioContext & { sinkId?: unknown }).sinkId) chooseSoundOutput(null).catch(() => {})
}

/**
 * Normalizes the element's volume while `enabled`, and puts its sound through `preset`. Nothing is built until one of
 * them is first asked for, and turning both off afterwards bypasses rather than unroutes, since an element cannot be
 * handed back. `available` is false once the engine turned the element down, which leaves it playing exactly as before,
 * and while an output is chosen that a routed element would not play on. `routed` is true from the moment the element
 * is going to be.
 *
 * With a `source`, the file is also analysed ahead of the playhead while it is on, reading only the byte `ranges`
 * given (all of them when undefined), or with a `tap`, from the audio playback remuxed.
 */
export const useVolumeNormalizer = (
  video: HTMLVideoElement | null,
  workletUrl: string | undefined,
  enabled: boolean,
  preset: SoundPreset | null,
  source?: LoudnessSource | { tap: PlaybackTap, audioStreamIndex: number },
  ranges?: [number, number][],
) => {
  const handle = useRef<VolumeNormalizer | null>(null)
  const [refused, setRefused] = useState(false)
  const [node, setNode] = useState<AudioWorkletNode | null>(null)
  const output = useSyncExternalStore(subscribeSoundOutput, chosenSoundOutput)
  const allowed = 'AudioContext' in globalThis && (!output || canSwitchRouted())
  // refuses every element, but only once it would be routed, and a preset alone is no reason to have it try
  const webkit = isAppleWebKit()
  const wanted = (enabled || !!preset && !webkit) && allowed

  useEffect(() => {
    if (!video || !workletUrl) return
    if (wanted && !handle.current) {
      const attached = attachVolumeNormalizer(video, workletUrl, { enabled, preset, output: output?.id })
      attached.context.addEventListener('error', leaveLostOutput)
      handle.current = attached
      attached.routed.then((routed) => {
        if (handle.current === attached) setNode(routed)
      }, (error) => {
        // released first, which closes a context that had not run yet: nothing was refused
        if (handle.current !== attached) return
        console.warn('[media-player] the volume normalizer is unavailable:', error)
        setRefused(true)
      })
    }
    handle.current?.setEnabled(enabled)
    handle.current?.setPreset(preset)
  }, [video, workletUrl, wanted, enabled, preset])

  useEffect(() => () => {
    handle.current?.release()
    handle.current = null
    setNode(null)
  }, [video])

  const rangesRef = useRef(ranges)
  rangesRef.current = ranges
  const analysis = useRef<ReturnType<typeof startLoudnessAnalysis> | null>(null)
  const sourceRef = useRef(source)
  sourceRef.current = source
  const { length, publicPath, libavWorkerUrl } = source && 'read' in source ? source : {}
  const tap = source && !('read' in source) ? source.tap : undefined
  const audioStreamIndex = source?.audioStreamIndex
  useEffect(() => {
    const current = sourceRef.current
    if (!node || !video || !workletUrl || !enabled || !current) return
    const started = startLoudnessAnalysis({ node, element: video, scriptUrl: workletUrl, source: current, ranges: rangesRef.current })
    analysis.current = started
    return () => {
      started.stop()
      analysis.current = null
    }
  }, [node, video, workletUrl, enabled, length, publicPath, libavWorkerUrl, audioStreamIndex, tap])

  useEffect(() => { analysis.current?.update(ranges) }, [ranges])

  return {
    available: !refused && (!!node || allowed),
    routed: !!node || !!video && !!workletUrl && wanted && !refused && !webkit,
  }
}
