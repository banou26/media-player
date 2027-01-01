import type { Cadence, CadenceDecision } from '@banou/cadence'
import type { FlyHighAssets, FlyHighStatus } from '../flyhigh'
import type { PlaybackOutput } from '../engine'
import type { SwitchableLayer, VideoLayer } from '../react/components/video-layer'
import type { MediaPlayerOptions } from '../react/video-player'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { attachFlyHigh } from '../flyhigh'
import { animeProfile, defaultMotionBlur, defaultPictureRate, preference, readPreferences, resolveBufferMs, savePreferences } from './preferences'
import { describeCadenceReason } from './reason'
import { CadenceSettings } from './settings'

/** The optional second profile requires the host's licensed FlyHigh v0.22.0 assets. */
export type CadenceAssets = { workerUrl: string, decoderUrl?: string, flyHigh?: FlyHighAssets }

type Session = { video: HTMLVideoElement, isAnime: boolean, cadence?: Cadence, status: () => string, slowHevc: () => boolean }
// Reattaching a layer to the same file replays its init buffer. The next file gets a different one.
const slowFiles = new WeakSet<ArrayBuffer>()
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
  const [motionSupported, setMotionSupported] = useState(true)
  useEffect(() => {
    const next = readPreferences(profile)
    // what comes back from the app is mostly what was just chosen here, and the same profile must not start the analysis again
    setSettings((now) => JSON.stringify(readPreferences(now)) === JSON.stringify(next) ? now : next)
  }, [JSON.stringify(profile)])
  const isAnime = !flyHigh || animeProfile(settings, anime)
  const mode = settings.preset === 'custom' ? settings.checks : settings.preset
  const bufferMs = resolveBufferMs(settings)
  const { pictureRate = defaultPictureRate, motionBlur = defaultMotionBlur } = settings
  const selected = useRef({ mode, bufferMs, pictureRate, motionBlur })
  const active = useRef<Session | undefined>(undefined)
  useLayoutEffect(() => {
    const previous = selected.current
    selected.current = { mode, bufferMs, pictureRate, motionBlur }
    const cadence = active.current?.cadence
    if (!cadence) return
    if (JSON.stringify(previous.mode) !== JSON.stringify(mode)) {
      active.current?.slowHevc()
      cadence.setMode(mode)
    }
    if (previous.bufferMs !== bufferMs) cadence.setBufferMs(bufferMs)
    if (previous.pictureRate !== pictureRate) cadence.setPictureRate?.(pictureRate)
    if (previous.motionBlur !== motionBlur) cadence.setMotionBlur?.(motionBlur)
  }, [mode, bufferMs, pictureRate, motionBlur])
  const mount = useCallback<VideoLayer>(({ video, canvas }) => {
    let message = 'Waiting for analysis'
    if (!isAnime) {
      const renderer = attachFlyHigh({
        video, canvas, ...flyHigh!,
        onStatus: (status) => { message = labels[status] },
      })
      const session: Session = {
        video, isAnime: false, slowHevc: () => false, status: () => message,
      }
      active.current = session
      return {
        onOutput: renderer.onOutput,
        destroy: () => {
          if (active.current === session) active.current = undefined
          renderer.destroy()
        },
      }
    }
    let cancelled = false
    let cadence: Cadence | undefined
    const pending: PlaybackOutput[] = []
    let hevc: ArrayBuffer | undefined
    // A skipped interval has no shot event. Remember it while the menu is closed and before a seek clears the decisions.
    const slowHevc = () => {
      if (!hevc) return false
      if (slowFiles.has(hevc)) return true
      if (!cadence || !cadence.decisions().some(d => !d.converted && d.reason === 'skipped to keep up')) return false
      slowFiles.add(hevc)
      return true
    }
    const session: Session = {
      video,
      isAnime: true,
      slowHevc,
      status: () => {
        if (!cadence) return message
        if (!canvas.hidden) {
          const { effectivePictureRate, pictureRate } = cadence.stats()
          return effectivePictureRate && effectivePictureRate !== pictureRate
            ? `Cadence on screen · ${effectivePictureRate} fps`
            : 'Cadence on screen'
        }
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
    void import('@banou/cadence').then(({ attachCadence }) => {
      if (cancelled) return
      cadence = attachCadence({
        video, canvas, workerUrl, decoderUrl, ...selected.current,
        onEvent: (event) => {
          if (event.type === 'original') message = event.reason
          if (event.type === 'ready') message = 'Checking motion'
        },
      })
      session.cadence = cadence
      setMotionSupported(typeof cadence.setPictureRate === 'function' && typeof cadence.setMotionBlur === 'function')
      for (const output of pending.splice(0)) cadence.onOutput(output)
    }, (error: unknown) => {
      if (cancelled) return
      message = 'Cadence unavailable'
      console.warn('[media-player] Cadence failed to load', error)
    })
    const destroy = () => {
      cancelled = true
      pending.length = 0
      video.removeEventListener('timeupdate', slowHevc)
      slowHevc()
      if (active.current === session) active.current = undefined
      cadence?.destroy()
    }
    video.addEventListener('timeupdate', slowHevc)
    // some shots take ten times as long as others, and those come close together
    return {
      bufferedEnd: true, loadAhead: 60, destroy,
      onOutput: output => {
        if (output.type === 'init') hevc = output.videoCodec === 'hevc' ? output.data : undefined
        if (output.type === 'run') slowHevc()
        if (cadence) cadence.onOutput(output)
        else pending.push(output)
      },
    }
  }, [isAnime, workerUrl, decoderUrl, flyHigh?.wasmUrl, flyHigh?.weightsUrl, flyHigh?.manifestUrl, flyHigh?.graphUrl])
  const status = useCallback(() => active.current?.status(), [])
  const timeline = useCallback(() => {
    const current = active.current
    return current?.isAnime
      ? { time: current.video.currentTime, decisions: current.cadence?.decisions() ?? [], slowHevc: current.slowHevc() }
      : { time: 0, decisions: [] as readonly CadenceDecision[] }
  }, [])
  return {
    label: 'Cadence', preference, mount, renderer: isAnime ? 'cadence' : 'flyhigh',
    available: typeof navigator !== 'undefined' && !!navigator.gpu && typeof OffscreenCanvas !== 'undefined',
    settings: <CadenceSettings settings={settings} anime={isAnime} chooseProfile={!!flyHigh} motionSupported={motionSupported}
      status={status} timeline={timeline}
      update={(next) => {
        setSettings(next)
        if (kept.onSettingsChange) kept.onSettingsChange({ cadence: next })
        else savePreferences(next)
      }} />,
  }
}
