import type { Remote } from 'osra'
import type { MediaPlayerLocalOptions, MediaPlayerSource, SleepTimer } from '@banou/media-player'
import type { EmbeddedOptions, EmbeddingApp, WireOption } from '../lib/embed/protocol'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { exitFullscreen, fullscreenElement, fullscreenEnabled, requestFullscreen } from '@banou/ponyfill/fullscreen'
import MediaPlayer, { usePlayer } from '@banou/media-player'

import { libavPath, playerAssets } from '../asset-urls'
import { usePlayerCadence } from '../cadence'
import { OPTION_NAMES, unpack } from '../lib/embed/protocol'
import { followAccount, settings, useSettings } from '../settings'

/** The longest wait. Without it libav asks for the file itself, and the player tells when that fails too. */
const decoder = libavPath().catch(libavPath).catch(() => playerAssets.publicPath)

type Video = { number: number, options: EmbeddedOptions }

let video: Video = { number: 0, options: {} }
let app: Remote<EmbeddingApp> | undefined
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const show = (number: number, sent: WireOption[]) => {
  const call = (path: string, args: unknown[]) => app!.call(number, path, args)
  const known = sent.filter(([name]) => OPTION_NAMES.some(option => option === name))
  const changed = Object.fromEntries(known.map(option => [option[0], unpack(option, call)]))
  video = { number, options: { ...number === video.number ? video.options : {}, ...changed } }
  for (const listener of listeners) listener()
}

/** Full screen on this page's own element, so it lasts from one video to the next. */
const useStage = () => {
  const ref = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(false)
  useEffect(() => {
    const events = ['fullscreenchange', 'webkitfullscreenchange']
    const sync = () => setActive(!!ref.current && fullscreenElement(document) === ref.current)
    for (const event of events) document.addEventListener(event, sync)
    return () => { for (const event of events) document.removeEventListener(event, sync) }
  }, [])
  const request = () => {
    void (active ? exitFullscreen(document) : requestFullscreen(ref.current!)).catch(() => {})
  }
  return { ref, fullscreen: fullscreenEnabled(document) ? { active, request } : undefined }
}

/**
 * Starts where the app asks, and without sound where the browser allows no other start. Once, since the player gets
 * ready again for another audio track.
 */
const Start = ({ at, autoplay, sleepTimer }: { at?: number, autoplay?: boolean, sleepTimer: SleepTimer | null }) => {
  const player = usePlayer()
  const ready = usePlayer(state => state.ready && state.duration > 0)
  const started = useRef(false)
  // it is null again once the time has passed
  const timer = useRef(sleepTimer)
  timer.current = sleepTimer ?? timer.current
  useEffect(() => {
    if (!ready || started.current) return
    started.current = true
    if (at) player.state.requestSeek?.(at)
    const media = player.target?.media as HTMLVideoElement | undefined
    const asleep = typeof timer.current === 'number' && timer.current <= Date.now()
    if (!autoplay || asleep || !media?.paused) return
    media.play().catch((cause: DOMException) => {
      if (cause.name !== 'NotAllowedError') return
      media.muted = true
      void media.play().catch(() => {})
    })
  }, [ready])
  return null
}

const Embedded = ({ port }: { port: MessagePort }) => {
  const { number, options } = useSyncExternalStore(subscribe, () => video)
  const [publicPath, setPublicPath] = useState('')
  useEffect(() => void decoder.then(setPublicPath), [])
  const chosen = useSettings()
  const cadence = usePlayerCadence(options.anime)
  const { ref, fullscreen } = useStage()
  const { blob, thumbnails, startAt, anime, ...sent } = options
  // kept here from one video to the next, unless the app keeps it
  const [ownTimer, setOwnTimer] = useState<SleepTimer | null>(null)
  const { sleepTimer = ownTimer } = sent
  const read = blob ? (offset: number, size: number) => blob.slice(offset, offset + size).arrayBuffer() : sent.read
  // with a size and nothing to read the player shows that it is loading
  const source = { size: blob?.size ?? sent.size, read: publicPath ? read : undefined } as MediaPlayerSource

  // The app plays the next episode, so it has to know what the viewer chose before or on another device.
  const { autoplayNext, onAutoplayNextChange } = sent
  useEffect(() => {
    if (chosen.autoplayNext !== undefined && autoplayNext !== undefined && chosen.autoplayNext !== autoplayNext) {
      onAutoplayNextChange?.(chosen.autoplayNext)
    }
  }, [number, autoplayNext === undefined, chosen.autoplayNext])

  // the app has not said yet what to play, and its first video would replace a player drawn before it
  if (!number) return null

  return (
    <div ref={ref} style={{ height: '100%' }}>
      <MediaPlayer
        key={number}
        {...sent as MediaPlayerLocalOptions}
        {...source}
        {...playerAssets}
        publicPath={publicPath}
        thumbnails={thumbnails && {
          all: [...thumbnails],
          at: time => thumbnails.find(({ startTime, endTime }) => time >= startTime && time < endTime),
        }}
        fullscreen={sent.fullscreen ?? fullscreen}
        sleepTimer={sleepTimer}
        onSleepTimerChange={value => {
          setOwnTimer(value)
          // of the video the app has open by now, since one that ended reports as it goes away
          video.options.onSleepTimerChange?.(value)
        }}
        settings={chosen}
        onSettingsChange={settings.change}
        videoLayer={cadence}
        expose={{ transport: port }}
      >
        <Start at={startAt} autoplay={sent.autoplay} sleepTimer={sleepTimer} />
      </MediaPlayer>
    </div>
  )
}

/**
 * Keys the player has no use for go on to the app's page, as they would if the player were part of it. The browser's own
 * stay: what is typed, Tab, and Enter or Space on a button.
 */
const forwardKeys = (host: Remote<EmbeddingApp>) => window.addEventListener('keydown', event => {
  const { key, code, repeat, altKey, ctrlKey, metaKey, shiftKey, target } = event
  const takers = 'input, textarea, select' + (key === 'Enter' || key === ' ' ? ', button' : '')
  if (key === 'Tab' || target instanceof Element && target.closest(takers)) return
  // once the player's own listeners have had it
  setTimeout(() => {
    if (!event.defaultPrevented) void host.key({ key, code, repeat, altKey, ctrlKey, metaKey, shiftKey }).catch(() => {})
  })
})

export const open = (host: Remote<EmbeddingApp>, port: MessagePort) => {
  app = host
  forwardKeys(host)
  void followAccount().catch(() => {})
  createRoot(document.body.appendChild(Object.assign(document.createElement('div'), { style: 'height: 100%' })))
    .render(<Embedded port={port} />)
}
