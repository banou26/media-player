import type { Cadence, CadenceDecision } from '@banou/cadence'
import type { FlyHighAssets, FlyHighStatus } from '../flyhigh'
import type { SwitchableLayer, VideoLayer } from '../react/components/video-layer'
import type { MediaPlayerOptions } from '../react/video-player'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { attachCadence } from '@banou/cadence'
import { attachFlyHigh } from '../flyhigh'
import { animeProfile, preference, readPreferences, resolveBufferMs, savePreferences } from './preferences'
import { describeCadenceReason } from './reason'
import { CadenceSettings } from './settings'

/** Supply the worker shipped with this build and the host's licensed FlyHigh v0.22.0 assets. */
export type CadenceAssets = { workerUrl: string, decoderUrl?: string, flyHigh: FlyHighAssets }

type Session = { video: HTMLVideoElement, cadence?: Cadence, status: () => string }
const labels: Record<FlyHighStatus, string> = {
  loading: 'Preparing FlyHigh', original: 'Original on screen', interpolating: 'FlyHigh on screen',
  unavailable: 'FlyHigh unavailable',
}

/** A local player's opt-in videoLayer. Pass the current title's anime hint, or omit it for unknown media.
 * A viewer override takes precedence until reset. Profile changes replace only the canvas and renderer.
 * An app that keeps the player's settings passes them here too, or the profile is remembered in this browser. */
export const useCadence = (
  { workerUrl, decoderUrl, flyHigh }: CadenceAssets, anime?: boolean, kept: Pick<MediaPlayerOptions, 'settings' | 'onSettingsChange'> = {},
): SwitchableLayer => {
  const profile = kept.settings?.cadence
  const [settings, setSettings] = useState(() => readPreferences(profile))
  useEffect(() => {
    if (!profile) return
    const next = readPreferences(profile)
    // what comes back from the app is mostly what was just chosen here, and the same profile must not start the analysis again
    setSettings((now) => JSON.stringify(readPreferences(now)) === JSON.stringify(next) ? now : next)
  }, [JSON.stringify(profile)])
  const isAnime = animeProfile(settings, anime)
  const mode = settings.preset === 'custom' ? settings.checks : settings.preset
  const bufferMs = resolveBufferMs(settings)
  const selected = useRef(mode)
  const selectedBufferMs = useRef(bufferMs)
  const active = useRef<Session | undefined>(undefined)
  const { wasmUrl, weightsUrl, manifestUrl, graphUrl } = flyHigh
  useLayoutEffect(() => {
    selected.current = mode
    active.current?.cadence?.setMode(mode)
  }, [mode])
  useLayoutEffect(() => {
    selectedBufferMs.current = bufferMs
    active.current?.cadence?.setBufferMs(bufferMs)
  }, [bufferMs])
  const mount = useCallback<VideoLayer>(({ video, canvas }) => {
    let message = 'Waiting for analysis'
    const cadence = isAnime
      ? attachCadence({
        video, canvas, workerUrl, decoderUrl, mode: selected.current, bufferMs: selectedBufferMs.current,
        onEvent: (event) => {
          if (event.type === 'original') message = event.reason
          if (event.type === 'ready') message = 'Checking motion'
        },
      })
      : undefined
    const renderer = cadence ?? attachFlyHigh({
      video, canvas, wasmUrl, weightsUrl, manifestUrl, graphUrl,
      onStatus: (status) => { message = labels[status] },
    })
    const session: Session = {
      video,
      cadence,
      status: () => {
        if (!cadence) return message
        if (!canvas.hidden) return 'Cadence on screen'
        const time = video.currentTime
        const shot = cadence.decisions().find(({ start, end }) => time >= start && time < end)
        if (shot) {
          if (shot.converted) return 'Original on screen'
          const detail = describeCadenceReason(shot)
          return detail ? 'Original · ' + detail : 'Original on screen'
        }
        return message
      },
    }
    active.current = session
    const destroy = () => {
      if (active.current === session) active.current = undefined
      renderer.destroy()
    }
    // some shots take ten times as long as others, and those come close together
    if (cadence) return { bufferedEnd: true, loadAhead: 60, onOutput: cadence.onOutput, destroy }
    return { onOutput: renderer.onOutput, destroy }
  }, [isAnime, workerUrl, decoderUrl, wasmUrl, weightsUrl, manifestUrl, graphUrl])
  const status = useCallback(() => active.current?.status(), [])
  const timeline = useCallback(() => {
    const current = active.current
    return current?.cadence
      ? { time: current.video.currentTime, decisions: current.cadence.decisions() }
      : { time: 0, decisions: [] as readonly CadenceDecision[] }
  }, [])
  return {
    label: 'Cadence', preference, mount, renderer: isAnime ? 'cadence' : 'flyhigh',
    available: typeof navigator !== 'undefined' && !!navigator.gpu && typeof OffscreenCanvas !== 'undefined',
    settings: <CadenceSettings settings={settings} anime={isAnime} status={status} timeline={timeline}
      update={(next) => {
        setSettings(next)
        if (kept.onSettingsChange) kept.onSettingsChange({ cadence: next })
        else savePreferences(next)
      }} />,
  }
}
