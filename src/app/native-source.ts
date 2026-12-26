import type Hls from 'hls.js'

import { isUnheard } from '@banou/ponyfill/black-picture'

import { hasDecoder } from '../asset-urls'
import { isBusy } from '../lib/utils/source'
import { decodeSong } from './decoded-song'
import { ask, isOffline, rest } from './links'

/** Seconds before each new try. A server that has answered after all of them has nothing that plays. */
const RESTS = [1, 2, 5, 10, 20, 20, 20]
/** A failure so long after the last try is a new one. */
const SETTLED_MS = 60_000

export type Trouble = 'lost' | 'failed'

/**
 * Plays a file or a link with what the browser has, and a song that it cannot play through our own decoder. A link that
 * had loaded goes on where it was after an outage.
 * `report` hears of trouble once what had loaded has been played.
 */
export const playNative = (
  element: HTMLMediaElement, input: File | string,
  { stream = false, play, report }: { stream?: boolean, play: boolean, report: (trouble?: Trouble) => void },
) => {
  const url = typeof input === 'string' ? input : URL.createObjectURL(input)
  const closing = new AbortController()
  const { signal } = closing
  // Safari's own player of streams can also send them to a television
  let own = !stream || 'webkitShowPlaybackTargetPicker' in element
  let hls: Hls | undefined
  let undecodable = false
  // whether our own decoder has taken over
  let decoding = false
  let closeDecoder = () => {}
  let loaded = false
  let anew = false
  let place = 0
  let wanted = play
  let trouble: Trouble | undefined
  let trying = false
  let tries = 0
  let triedAt = -Infinity
  // how often in a row it was seen to have decoded no picture
  let dark = 0
  let stall: { lost: boolean } | undefined

  const tell = () => {
    const stuck = trouble === 'failed' || element.error || element.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
    if (!stuck) return report()
    // A stream can wait for the network without raising an error that needs a restart.
    const offline = typeof input === 'string' && (!navigator.onLine || stall?.lost)
    const waiting = !element.ended && (!element.paused || element.seeking)
    report(trouble ?? (offline && waiting ? 'lost' : undefined))
  }
  const ready = () => {
    // Progress can be for data at the old position while a seek still waits.
    if (element.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) stall = undefined
    tell()
  }
  const set = (now?: Trouble) => {
    trouble = now
    tell()
  }
  const start = () => { if (wanted) void element.play().catch(() => {}) }
  const giveUp = () => {
    // only Chromium does that by itself, and what is not paused counts as loading
    element.pause()
    set('failed')
  }

  const openStream = async () => {
    const { default: Hls } = await import('hls.js')
    if (signal.aborted || !Hls.isSupported()) return false
    const opened = new Hls({ liveDurationInfinity: true })
    // the tries after that are made here, once the server answers
    opened.config.fragLoadPolicy.default.errorRetry!.maxNumRetry = 2
    let missing = 0
    opened.on(Hls.Events.FRAG_LOADED, () => {
      missing = 0
      set()
    })
    opened.on(Hls.Events.ERROR, (_, { fatal, type, frag, response }) => {
      const status = response?.code ?? 0
      if (status >= 400 && status < 500 && status !== 429 && typeof frag?.sn === 'number' && missing++ < 5) {
        // What a list says of a piece it does not have. hls.js then goes on behind it, which it does by itself in live streams only.
        frag.gap = true
        frag.tagList.push(['GAP'])
        if (fatal) opened.startLoad()
      } else if (fatal) {
        undecodable = type === Hls.ErrorTypes.MEDIA_ERROR
        void recover()
      }
    })
    opened.loadSource(url)
    opened.attachMedia(element)
    hls = opened
    return true
  }
  const open = async () => {
    hls?.destroy()
    hls = undefined
    const opened = !own && await openStream().catch(() => false)
    if (signal.aborted) return
    if (!opened) {
      if (decoding) closeDecoder = decodeSong(element, input)
      else element.src = url
      if (place) element.currentTime = place
    }
    start()
  }

  const retry = async () => {
    set('lost')
    let seconds = RESTS[tries++]
    const pressed = () => new Promise(resolve => element.addEventListener('play', resolve, { once: true, signal }))
    let answer: Response | undefined
    do {
      await Promise.race([rest(seconds), pressed()])
      if (signal.aborted) return
      answer = await ask(url)
      if (isBusy(answer)) seconds = Math.min(seconds * 2, 30)
      // what has never played does not wait for a busy server for ever
    } while (isBusy(answer) ? loaded || ++tries < RESTS.length : !answer)
    if (signal.aborted) return
    triedAt = performance.now()
    if (!hls || !loaded) return open()
    if (undecodable || element.error) hls.recoverMediaError()
    else hls.startLoad()
    start()
  }
  const recover = async () => {
    if (trying || signal.aborted) return
    trying = true
    const settled = performance.now() - triedAt > SETTLED_MS
    if (settled) tries = 0
    // it has loaded once more, and fails where it did before
    const damaged = anew && wanted && !settled && element.currentTime - place < 1
    anew = false
    // a radio has no end, and starts over
    if (Number.isFinite(element.duration)) place = element.currentTime
    const again = typeof input === 'string' && !damaged && tries < RESTS.length
      && (loaded || await isOffline() || isBusy(await ask(url)))
    if (signal.aborted) return
    if (again) await retry()
    else if (!own) {
      // the browser's own player needs no leave from the server to read a stream
      own = true
      await open()
    } else if (!decoding && hasDecoder) {
      decoding = true
      loaded = false
      await open()
    } else giveUp()
    trying = false
  }

  // Chromium pauses what fails, and tells so after the error
  let dropped = false
  const events: Record<string, () => void> = {
    // so Safari opens FLAC in Ogg, and then waits for ever
    loadedmetadata: () => { if (!element.duration) void recover() },
    loadeddata: () => {
      loaded = anew = true
      set()
    },
    waiting: tell, playing: ready, canplay: ready, seeking: tell,
    stalled: async () => {
      // Native streams can retry silently. A slow segment also stalls, so check the server before reporting a loss.
      if (!stream || !loaded || typeof input !== 'string' || !navigator.onLine || trying || stall) return
      const check = { lost: false }
      stall = check
      const answer = await ask(url)
      if (signal.aborted || stall !== check) return
      if (answer && !isBusy(answer)) stall = undefined
      else check.lost = true
      tell()
    },
    progress: () => { if (stall) ready() },
    error: () => {
      // what the browser reads by itself plays on
      if (isUnheard(element.error) && !decoding) return
      dropped = wanted && element.paused
      void recover()
    },
    pause: () => {
      if (!dropped) wanted = false
      dropped = false
    },
    play: () => {
      wanted = true
      dropped = false
      // without an error it is only the picture that is missing, and the sound may still do
      if (trouble !== 'failed' || !element.error) return
      tries = 0
      void recover()
    },
    // Safari plays on in the dark when it cannot decode the picture, as on an iPhone H.264 in 10 bits. All that tells is that
    // it counts every picture as corrupted, some even twice (WebKit 26.5). That has to hold for 3 s, for the counts are up to
    // 2 s old and a film can begin damaged.
    timeupdate: () => {
      const { totalVideoFrames: all = 0, corruptedVideoFrames: lost = 0 } = (element as Partial<HTMLVideoElement>).getVideoPlaybackQuality?.() ?? {}
      dark = lost && lost >= all ? dark + 1 : 0
      if (dark === 12 || (dark && element.ended)) giveUp()
    },
  }
  for (const [type, act] of Object.entries(events)) element.addEventListener(type, act, { signal })
  if (typeof input === 'string') {
    window.addEventListener('offline', tell, { signal })
    window.addEventListener('online', tell, { signal })
  }
  // Safari stands still at damage in an M4A, and in a song that it takes for an MP3 over the tag in front of it
  let stood = NaN
  const watch = setInterval(() => {
    const { localName, currentTime, paused, readyState } = element
    // a film can have a reason to: Chromium stops a silent one that nobody sees
    const plays = localName === 'audio' && !paused && readyState > HTMLMediaElement.HAVE_CURRENT_DATA
    if (plays && currentTime === stood && !decoding) void recover()
    stood = plays ? currentTime : NaN
  }, 1000)
  void open()

  return () => {
    closing.abort()
    clearInterval(watch)
    hls?.destroy()
    closeDecoder()
    element.pause()
    element.removeAttribute('src')
    element.load()
    if (typeof input !== 'string') URL.revokeObjectURL(url)
  }
}
