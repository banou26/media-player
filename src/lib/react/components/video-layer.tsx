import type { ReactNode } from 'react'
import type { PlaybackTap } from '../../audio/playback-tap'
import type { CorePlaybackOutput, PlaybackOutput } from '../../engine'

import { createContext, useLayoutEffect, useRef, useState } from 'react'

import { softwareSurfaces } from '../../engine/video-surface'

/**
 * Mounted video layer controller returned by {@link VideoLayer}. Pass `bufferedEnd: true` to opt into
 * `run.bufferedEnd` and `buffered-end` when an earlier seek-back run coalesces into a retained EOF range.
 */
export type VideoLayerInstance =
  | { onOutput: (output: CorePlaybackOutput) => void, destroy: () => void, bufferedEnd?: false }
  | { onOutput: (output: PlaybackOutput) => void, destroy: () => void, bufferedEnd: true }

/**
 * Enhance a local picture while the video keeps its clock, sound and controls. The canvas starts hidden.
 * Show it only while the replacement is current. The player owns each buffer and may append it again.
 * Copy any bytes kept, changed or transferred. A late attachment receives init and run before new fragments.
 */
export type VideoLayer = (surface: { video: HTMLVideoElement, canvas: HTMLCanvasElement }) => VideoLayerInstance

/** A named enhancement with a stored on/off switch and optional profile controls. */
export type SwitchableLayer = {
  label: string
  preference: string
  available: boolean
  mount: VideoLayer
  /** Contents of the Settings submenu, kept separate from the on/off switch. */
  settings?: ReactNode
  /** Change when switching renderers that require incompatible canvas contexts. */
  renderer?: string
}

type LayerControl = { settings?: ReactNode, label: string, available: boolean, enabled: boolean, toggle: () => void }
export const LayerContext = createContext<LayerControl | undefined>(undefined)

export const useVideoLayer = (option: VideoLayer | SwitchableLayer | undefined, native: boolean) => {
  const choice = typeof option === 'object' ? option : undefined
  const key = choice?.preference
  const [saved, setSaved] = useState(() => {
    try { return key && localStorage.getItem(key) === 'on' ? key : undefined } catch { return undefined }
  })
  const enabled = !!key && saved === key
  const available = native && !!choice?.available
  const control = choice && {
    label: choice.label, settings: choice.settings, available, enabled: available && enabled,
    toggle: () => {
      if (!available) return
      setSaved(enabled ? undefined : choice.preference)
      try { localStorage.setItem(choice.preference, enabled ? 'off' : 'on') } catch { /* Storage may be blocked in a frame. */ }
    },
  }
  const mount = typeof option === 'function' ? option : enabled && available ? choice?.mount : undefined
  return { control, renderer: choice?.renderer, mount: native ? mount : undefined }
}

export const VideoLayerCanvas = ({ video, tap, mount }: { video: HTMLVideoElement, tap: PlaybackTap, mount: VideoLayer }) => {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = ref.current!
    let layer: ReturnType<VideoLayer> | undefined
    const close = () => {
      const active = layer
      layer = undefined
      try { active?.destroy() } catch (error) {
        console.warn('[media-player] the video layer could not close', error)
      }
      canvas.hidden = true
    }
    const failed = (error: unknown) => {
      close()
      console.warn('[media-player] the video layer is unavailable', error)
    }
    try {
      layer = mount({ video, canvas })
    } catch (error) {
      failed(error)
      return
    }
    const detach = tap.attachVideo((output) => {
      if (softwareSurfaces.has(video)) return close()
      try { (layer?.onOutput as ((output: PlaybackOutput) => void) | undefined)?.(output) } catch (error) { failed(error) }
    }, { bufferedEnd: !!layer.bufferedEnd })
    return () => { detach(); close() }
  }, [video, tap, mount])

  return (
    <canvas
      ref={ref} data-video-layer="" hidden aria-hidden="true"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none' }}
    />
  )
}
