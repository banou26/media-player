import type { ReactNode } from 'react'
import type { PlaybackTap } from '../../audio/playback-tap'
import type { CorePlaybackOutput, PlaybackOutput } from '../../engine'
import type { MediaPlayerOptions } from '../video-player'

import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { attachAnime4K, canUpscale } from '../../anime4k'
import { attachDeband, canDeband } from '../../deband'
import { softwareSurfaces } from '../../engine/video-surface'
import { useSetting } from '../settings'

/**
 * Mounted video layer controller returned by {@link VideoLayer}. Pass `bufferedEnd: true` to opt into
 * `run.bufferedEnd` and `buffered-end` when an earlier seek-back run coalesces into a retained EOF range, and as
 * `loadAhead` how many seconds of the film it needs ahead of the playhead, where the player would load less by itself.
 */
export type VideoLayerInstance = { destroy: () => void, loadAhead?: number } & (
  | { onOutput: (output: CorePlaybackOutput) => void, bufferedEnd?: false }
  | { onOutput: (output: PlaybackOutput) => void, bufferedEnd: true }
)

/**
 * Enhance a local picture while the video keeps its clock, sound and controls. The canvas starts hidden.
 * Show it only while the replacement is current. The player owns each buffer and may append it again.
 * Copy any bytes kept, changed or transferred. A late attachment receives init and run before new fragments.
 */
export type VideoLayer = (surface: { video: HTMLVideoElement, canvas: HTMLCanvasElement }) => VideoLayerInstance

/** A named enhancement with an on/off switch and optional profile controls. */
export type SwitchableLayer = {
  label: string
  /** What the viewer's choice is remembered as: `videoLayer` in the settings an app keeps, else a key of localStorage. */
  preference: string
  available: boolean
  mount: VideoLayer
  /** Contents of the Settings submenu, kept separate from the on/off switch. */
  settings?: ReactNode
  /** Change when switching renderers that require incompatible canvas contexts. */
  renderer?: string
}

type LayerControl = { settings?: ReactNode, label: string, available: boolean, enabled: boolean, toggle: () => void }
/** The layers in the settings menu. `ask` looks for the ones that take a moment to find, before the menu shows. */
export const LayersContext = createContext<{ layers: LayerControl[], ask: () => void }>({ layers: [], ask: () => {} })

const ANIME4K: SwitchableLayer = {
  label: 'Anime4K', preference: 'media-player.anime4k', available: true, renderer: 'anime4k', mount: attachAnime4K,
}

const DEBAND: SwitchableLayer = {
  label: 'Deband', preference: 'media-player.deband', available: true, renderer: 'deband', mount: attachDeband,
}

/**
 * The app's named layer and the player's own upscaler and debander, of which the viewer has one on at most. A plain
 * function is always on, and then nothing is offered. `native` is false for a picture the player decodes itself, and
 * `hdr` is undefined until it is known.
 */
export const useVideoLayer = (options: MediaPlayerOptions, native: boolean, hdr: boolean | undefined) => {
  const option = 'media' in options ? undefined : options.videoLayer
  const known = typeof option === 'object' ? [option, ANIME4K, DEBAND] : [ANIME4K, DEBAND]
  const offered = !('media' in options) && typeof option !== 'function'
  // an app that keeps no settings has the choice remembered here, a key per layer
  const [remembered] = useState(() => {
    try { return known.find((layer) => localStorage.getItem(layer.preference) === 'on')?.preference ?? null } catch { return null }
  })
  const [chosen, choose] = useSetting(options, 'videoLayer', remembered)
  const [upscales, setUpscales] = useState(false)
  const [debands, setDebands] = useState(false)
  const ask = useCallback(() => {
    if (!offered) return
    void canUpscale().then(setUpscales)
    setDebands(canDeband())
  }, [offered])
  const needsProbe = chosen === ANIME4K.preference || chosen === DEBAND.preference
  useEffect(() => { if (needsProbe) ask() }, [needsProbe, ask])

  // a frame taken off an HDR video holds its raw values, which look nothing like what the browser shows
  const upscalable = upscales && native && hdr === false
  const debandable = debands && native && hdr === false
  const named = offered ? known.filter((layer) => (layer !== ANIME4K || upscalable) && (layer !== DEBAND || debandable)) : []
  const layers = named.map(({ label, settings, preference, available: usable }): LayerControl => {
    const available = native && usable
    const enabled = available && chosen === preference
    return {
      label, settings, available, enabled,
      toggle: () => {
        if (!available) return
        choose(enabled ? null : preference)
        if (options.onSettingsChange) return
        try {
          for (const layer of known) localStorage.setItem(layer.preference, layer.preference === preference && !enabled ? 'on' : 'off')
        } catch { /* Storage may be blocked in a frame. */ }
      },
    }
  })
  const active = named.find((_, index) => layers[index]!.enabled)
  const mount = typeof option === 'function' ? option : active?.mount
  return { layers, ask, renderer: active?.renderer, mount: native ? mount : undefined }
}

export const VideoLayerCanvas = ({ video, tap, mount, onCanvasRef }: {
  video: HTMLVideoElement
  tap: PlaybackTap
  mount: VideoLayer
  onCanvasRef?: (canvas: HTMLCanvasElement | null) => void
}) => {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = ref.current!
    onCanvasRef?.(canvas)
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
      return () => { onCanvasRef?.(null) }
    }
    const detach = tap.attachVideo((output) => {
      if (softwareSurfaces.has(video)) return close()
      try { (layer?.onOutput as ((output: PlaybackOutput) => void) | undefined)?.(output) } catch (error) { failed(error) }
    }, { bufferedEnd: !!layer.bufferedEnd, loadAhead: layer.loadAhead })
    return () => { detach(); close(); onCanvasRef?.(null) }
  }, [video, tap, mount, onCanvasRef])

  return (
    <canvas
      ref={ref} data-video-layer="" hidden aria-hidden="true"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none' }}
    />
  )
}
