import type { ExternalSubtitleTrack, RemuxerInput, SleepTimer } from '@banou/media-player'
import type { Dispatch, SetStateAction } from 'react'

import { inputToRemuxerInput, readDroppedSubtitleFiles } from '@banou/media-player'
import { useEffect, useRef, useState } from 'react'

import type { Access, AccessMap, LocalFile } from './files'
import type { History, Library, Media, Progress, Repeat } from './library'
import type { View } from './workspace'
import { DecoderLoadError, libavPath } from '../asset-urls'
import { settings } from '../settings'
import { asFile, isThere, requestRead, resolveFile } from './files'
import { resumable, step } from './library'
import { isStream } from './playlists'

/** Each open has its own identity even if two sources have exactly the same byte length. */
export type Playing = {
  item: Media
  sequence: number
  /** Whether a person asked for it, and the queue did not come to it by itself. */
  gesture: boolean
  source?: RemuxerInput & { publicPath: string }
  native?: File | string
  subtitles: ExternalSubtitleTrack[]
  selected?: { id: string, seq: number }
  start: number
}

const params = new URLSearchParams(location.search)
const readDelay = Number(params.get('readDelay'))
if (params.has('seekDebug')) Object.assign(window, { __mediaPlayerSeekDebug: true })
export const seekBudget = params.has('seekBudget') ? Number(params.get('seekBudget')) : undefined

/** Whether a sleep timer has run out. */
export const isOver = (timer?: SleepTimer | null) => typeof timer === 'number' && timer <= Date.now()

const tracksFor = async (files: LocalFile[]) => {
  const loaded = await Promise.all(files.slice(0, 32).map(file => asFile(file).catch(() => null)))
  return readDroppedSubtitleFiles(loaded.filter(file => file !== null))
}

const networkSource = async (url: string, name: string) => {
  const source = await inputToRemuxerInput({ url, name })
  // Cross-origin servers can expose the two-byte probe's Content-Length but hide Content-Range.
  if (source.length > 2) return source
  const head = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(12_000) })
  const length = Number(head.headers.get('content-length'))
  if (head.ok && Number.isSafeInteger(length) && length > 2) return inputToRemuxerInput({ url, name, length })
}

/** Choosing the file or its folder again would not help. */
class Unplayable extends Error {}

const readFile = async (item: Media, access: Access) => {
  const local = await resolveFile(item, access).catch(async cause => {
    if (cause.name === 'NotFoundError' && await isThere(access.entry)) throw new Unplayable('Missing file: “' + item.name + '”')
    throw cause
  })
  // In Chromium a file from an input also has no size once it is gone from the disk, but then it cannot be read.
  if (!local.file.size && !(await local.file.arrayBuffer()).byteLength) throw new Unplayable('Empty file: “' + item.name + '”')
  return local
}

const load = async (item: Media, access: AccessMap, gesture: boolean) => {
  const key = item.folder ?? item.id
  const handle = access.get(key)
  // A new entry tells every preview from this folder that it can be read again.
  if (handle && gesture && await requestRead(handle.entry)) access.set(key, { ...handle })
  const local = handle && await readFile(item, handle)
  const input = item.url ?? local?.file
  if (!input) throw new Error('File unavailable')
  if (item.audio || (item.url && isStream(item.url))) return { native: input, subtitles: [] }

  const [source, subtitles] = await Promise.all([
    typeof input === 'string' ? networkSource(input, item.name).catch(() => undefined)
      : inputToRemuxerInput({ blob: input }),
    local ? tracksFor(local.subtitles).catch(() => []) : [],
  ])
  // A server may permit native video playback without exposing a byte-range reader to the page.
  if (!source) return { native: input, subtitles }
  if (readDelay > 0) {
    const read = source.read
    source.read = async (offset, size) => {
      await new Promise(resolve => setTimeout(resolve, readDelay))
      return read(offset, size)
    }
  }
  return { source: { ...source, publicPath: await libavPath() }, subtitles }
}

/** Preserve the original play request across the user's permission prompt. */
export type Reconnect = { item: Media, queue?: string[], resume: boolean }

type Options = {
  access: AccessMap
  library: Library
  items: Map<string, Media>
  history: History
  setHistory: Dispatch<SetStateAction<History>>
  setQueue: (ids: string[]) => void
  view: View
  setView: (view: View) => void
  reconnect: (request: Reconnect) => void
  notify: (message: string) => void
}

/** The queue belongs to the app. Only successfully resolved sources replace the active player. */
export const usePlayback = ({ access, library, items, history, setHistory, setQueue, view, setView, reconnect, notify }: Options) => {
  const [playing, setPlaying] = useState<Playing>()
  const [pending, setPending] = useState<Media>()
  const expanded = !!playing && view !== 'library'
  const beside = expanded && view === 'beside'
  const setExpanded = (expand: boolean) => setView(expand ? 'theater' : 'library')
  const setBeside = (open: boolean) => setView(open ? 'beside' : 'theater')
  const [showQueue, setShowQueue] = useState(false)
  const [repeat, setRepeat] = useState<Repeat>('off')
  // for this visit, from one item to the next
  const [sleepTimer, setSleepTimer] = useState<SleepTimer | null>(null)
  const ticket = useRef(0)
  // what could not be played, until a person tries one of them again or opens one that can, or another has played to its end
  const failed = useRef(new Set<string>()).current
  const current = playing?.item.id
  const along = (direction: 1 | -1) =>
    current && step(library.queue.filter(id => id === current || !failed.has(id)), current, direction, repeat)
  /** For a person, who can still try what has failed once nothing else is left. */
  const around = (direction: 1 | -1) => {
    const id = along(direction)
    return id && id !== current ? id : current && step(library.queue, current, direction, repeat)
  }
  const next = around(1)
  const previous = around(-1)
  const cancel = () => {
    ++ticket.current
    setPending(undefined)
  }
  useEffect(() => () => { ++ticket.current }, [])

  const play = async (item: Media, queue?: string[], resume = true, gesture = true) => {
    const sequence = ++ticket.current
    if (gesture) {
      notify('')
      // or Next would come back to a first one that is gone for good, and never to the others
      if (failed.has(item.id)) failed.clear()
      // it ran out with nothing playing, and now someone opens this
      if (isOver(sleepTimer)) setSleepTimer(null)
    }
    setPending(item)
    try {
      const content = await load(item, access, gesture)
      if (sequence !== ticket.current) return
      const progress = history[item.id]
      const start = resume && library.keepHistory && resumable(item, progress) ? progress.time : 0
      if (gesture) failed.clear()
      setPlaying({ item, sequence, gesture, ...content, start })
      if (queue) setQueue(queue)
      if ((queue || !playing) && !beside) {
        setExpanded(true)
        setShowQueue(false)
      }
    } catch (cause) {
      if (sequence !== ticket.current) return
      failed.add(item.id)
      if (!gesture) latest.current(item)
      else if (cause instanceof Unplayable || cause instanceof DecoderLoadError) notify(cause.message)
      else if (item.url) notify('Could not open the link. Check the address and byte-range support.')
      else reconnect({ item, queue, resume })
    } finally {
      if (sequence === ticket.current) setPending(undefined)
    }
  }

  const select = (id: string, gesture = true) => {
    const item = items.get(id)
    if (item) void play(item, undefined, id !== current, gesture)
  }

  const addSubtitles = async (files: LocalFile[]) => {
    try {
      const tracks = await tracksFor(files)
      if (!tracks.length || !playing?.source) return notify('Open a video and choose a supported subtitle file.')
      setPlaying(active => active?.sequence === playing.sequence ? {
        ...active, subtitles: [...active.subtitles, ...tracks].slice(-64),
        selected: { id: tracks[0].id, seq: (active.selected?.seq ?? 0) + 1 },
      } : active)
      // the player takes this for the app's doing, but it is the viewer's choice, for the next videos too
      const { language } = tracks[0]
      if (language !== 'und' || settings.get().subtitleLanguage === null) settings.change({ subtitleLanguage: language })
    } catch { notify('Could not read the subtitles. Choose another file.') }
  }

  const remember = (progress: Progress) => {
    if (current && library.keepHistory && !playing?.item.temporary) {
      setHistory(entries => ({ ...entries, [current]: progress }))
    }
  }

  const goOn = () => {
    if (sleepTimer === 'episode') return
    const id = repeat === 'one' ? current : settings.get().autoplayNext === false ? undefined : along(1)
    if (id && !failed.has(id)) select(id, false)
  }

  /** An item that a person asked for stays. */
  const passOver = (item: Media, stay = false) => {
    failed.add(item.id)
    notify('Could not play “' + item.name + '”.')
    if (!stay) goOn()
  }
  const latest = useRef(passOver)
  latest.current = passOver

  /** A file that stopped after its header comes to its end as well, but without having played. */
  const ended = (played: boolean) => {
    if (pending || !playing) return
    if (!played) return passOver(playing.item, playing.gesture)
    failed.clear()
    goOn()
  }

  /** What is playing cannot go on. An item that a person asked for stays, with the player's own message. */
  const giveUp = () => { if (playing && !playing.gesture && !pending) passOver(playing.item) }

  const close = () => {
    cancel()
    setPlaying(undefined)
    setExpanded(false)
    setShowQueue(false)
  }

  return {
    playing, pending, current, previous, next, repeat, setRepeat, sleepTimer, setSleepTimer, expanded, setExpanded, beside, setBeside, showQueue, setShowQueue,
    play, cancel, select, ended, giveUp, close, remember, addSubtitles,
  }
}

export type Playback = ReturnType<typeof usePlayback>
