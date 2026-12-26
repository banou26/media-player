import type { ExternalSubtitleTrack, RemuxerInput, SleepTimer } from '@banou/media-player'
import type { Dispatch, SetStateAction } from 'react'

import { inputToRemuxerInput, readDroppedSubtitleFiles } from '@banou/media-player'
import { useEffect, useRef, useState } from 'react'

import type { Access, AccessMap, LocalFile } from './files'
import type { History, Library, Media, Progress, Repeat } from './library'
import type { View } from './workspace'
import { DecoderLoadError, hasDecoder, libavPath } from '../asset-urls'
import { pictureInFile } from '../lib/engine/file-picture'
import { isAppleWebKit } from '../lib/utils/apple'
import { settings } from '../settings'
import { asFile, isThere, requestRead, resolveFile } from './files'
import { extension, resumable, step } from './library'
import { isOffline, lookAt, rest } from './links'

/** Each open has its own identity even if two sources have exactly the same byte length. */
export type Playing = {
  item: Media
  sequence: number
  /** Whether a person asked for it, and the queue did not come to it by itself. */
  gesture: boolean
  /** The file or the link itself, for the browser's own player where there is no `source`. */
  input: File | string
  /** Whether the link is an HLS stream. */
  stream?: boolean
  source?: RemuxerInput & { publicPath: string }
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

/** Choosing the file or its folder again would not help. */
class Unplayable extends Error {}

const readFile = async (item: Media, access: Access) => {
  const local = await resolveFile(item, access).catch(async cause => {
    if (cause.name === 'NotFoundError' && await isThere(access.entry)) throw new Unplayable('Missing file: “' + item.name + '”')
    throw cause
  })
  // A file from an input that is gone from the disk cannot be read. In Chromium it has no size then, elsewhere the old one.
  const { file } = local
  const { byteLength } = await (file.size ? file.slice(0, 1) : file).arrayBuffer()
  if (!byteLength) throw new Unplayable('Empty file: “' + item.name + '”')
  return local
}

/** Nothing for a link that leads to a playlist. */
const load = async (item: Media, access: AccessMap, gesture: boolean, wait: (seconds: number) => Promise<void>) => {
  const key = item.folder ?? item.id
  const handle = access.get(key)
  // A new entry tells every preview from this folder that it can be read again.
  if (handle && gesture && await requestRead(handle.entry)) access.set(key, { ...handle })
  const local = handle && await readFile(item, handle)
  const input = item.url ?? local?.file
  if (!input) throw new Error('File unavailable')
  if (item.audio) return { item, input, subtitles: [] }

  const [{ kind, source }, subtitles] = await Promise.all([
    typeof input === 'string' ? lookAt(input, item.name, wait)
      : inputToRemuxerInput({ blob: input }).then(source => ({ kind: 'film', source })),
    local ? tracksFor(local.subtitles).catch(() => []) : [],
  ])
  if (kind === 'list') return
  if (kind === 'page') throw new Error('A page behind the link')
  // Safari's own player turns a film that a phone took upright, in the page and in its full screen, which shows nothing of ours. And
  // it leaves ProRes to the computer's own chip, where our decoder is busy with 1080p and too slow for 4K
  const picture = source && isAppleWebKit() ? await pictureInFile(source.read).catch(() => undefined) : undefined
  const chip = picture?.format.startsWith('ap') && document.createElement('video').canPlayType(`video/quicktime; codecs="${picture.format}"`)
  if (!source || !hasDecoder || picture?.turn || chip) return { item: { ...item, audio: kind === 'sound' }, input, stream: kind === 'stream', subtitles }
  if (readDelay > 0) {
    const read = source.read
    source.read = async (offset, size) => {
      await new Promise(resolve => setTimeout(resolve, readDelay))
      return read(offset, size)
    }
  }
  return { item, input, source: { ...source, publicPath: await libavPath() }, subtitles }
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
  /** A file that the browser gives only after a press, where nobody made one. */
  ask: (item: Media) => void
  openList: (link: Media) => void
  notify: (message: string) => void
}

/** The queue belongs to the app. Only successfully resolved sources replace the active player. */
export const usePlayback = ({
  access, library, items, history, setHistory, setQueue, view, setView, reconnect, ask, openList, notify,
}: Options) => {
  const [playing, setPlaying] = useState<Playing>()
  const [pending, setPending] = useState<Media>()
  const [offline, setOffline] = useState(false)
  const expanded = !!playing && view !== 'library'
  const beside = expanded && view === 'beside'
  const setExpanded = (expand: boolean) => setView(expand ? 'theater' : 'library')
  const setBeside = (open: boolean) => setView(open ? 'beside' : 'theater')
  const [showQueue, setShowQueue] = useState(false)
  const [repeat, setRepeat] = useState<Repeat>('off')
  // for this visit, from one item to the next
  const [sleepTimer, setTimer] = useState<SleepTimer | null>(null)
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
  const startOf = (item: Media) => {
    const progress = history[item.id]
    return resumable(item, progress) ? progress.time : 0
  }

  const play = async (item: Media, queue?: string[], resume = true, gesture = true) => {
    const sequence = ++ticket.current
    if (gesture) {
      notify('')
      // or Next would come back to a first one that is gone for good, and never to the others
      if (failed.has(item.id)) failed.clear()
      // it ran out with nothing playing, and now someone opens this
      if (isOver(sleepTimer)) setTimer(null)
    }
    setPending(item)
    setOffline(false)
    try {
      const content = await load(item, access, gesture, async seconds => {
        if (sequence !== ticket.current) throw new DOMException('Cancelled', 'AbortError')
        setOffline(true)
        await rest(seconds)
      })
      if (sequence !== ticket.current) return
      if (!content && gesture) return openList(item)
      if (!content) throw new Error('A playlist in the queue')
      if (gesture) failed.clear()
      setPlaying({ sequence, gesture, ...content, start: resume ? startOf(content.item) : 0 })
      if (queue) setQueue(queue)
      if ((queue || !playing) && !beside) {
        setExpanded(true)
        setShowQueue(false)
      }
    } catch (cause) {
      if (sequence !== ticket.current) return
      if (!gesture && (cause as Error).name === 'NotAllowedError') return ask(item)
      failed.add(item.id)
      if (!gesture) latest.current.passOver(item)
      else if (cause instanceof Unplayable || cause instanceof DecoderLoadError) notify(cause.message)
      else if (item.url) notify('Could not open the link. Check the address and byte-range support.')
      else reconnect({ item, queue, resume })
    } finally {
      if (sequence === ticket.current) setPending(undefined)
    }
  }

  /** Shows the player with what is playing. Anything else starts, and so does what has failed. */
  const open = (item: Media, queue?: string[]) => {
    if (item.id === current && !failed.has(item.id)) setExpanded(true)
    else void play(item, queue)
  }

  const select = (id: string, gesture = true) => {
    const item = items.get(id)
    if (item) void play(item, undefined, id !== current, gesture)
  }

  const addSubtitles = async (files: LocalFile[]) => {
    try {
      const tracks = await tracksFor(files)
      if (!tracks.length || !playing || playing.item.audio) return notify('Open a video and choose a supported subtitle file.')
      setPlaying(active => active?.sequence === playing.sequence ? {
        ...active, subtitles: [...active.subtitles, ...tracks].slice(-64),
        selected: { id: tracks[0].id, seq: (active.selected?.seq ?? 0) + 1 },
      } : active)
      // the player takes this for the app's doing, but it is the viewer's choice, for the next videos too
      const { language } = tracks[0]
      if (language !== 'und' || settings.get().subtitleLanguage == null) settings.change({ subtitleLanguage: language })
    } catch { notify('Could not read the subtitles. Choose another file.') }
  }

  const remember = (progress: Progress) => {
    // what another tab has removed from the library plays on here
    if (current && items.has(current) && library.keepHistory && !playing?.item.temporary) {
      setHistory(entries => ({ ...entries, [current]: progress }))
    }
  }

  const goOn = (again?: () => void) => {
    if (sleepTimer === 'episode') return
    const id = repeat === 'one' ? current : settings.get().autoplayNext === false ? undefined : along(1)
    if (again && id === current) again()
    else if (id && !failed.has(id)) select(id, false)
  }

  /** An item that a person asked for stays. */
  const passOver = (item: Media, stay = false) => {
    failed.add(item.id)
    notify('Could not play “' + item.name + '”.')
    if (!stay) goOn()
  }
  const latest = useRef({ passOver, play })
  latest.current = { passOver, play }

  /** A file that stopped after its header comes to its end as well, but without having played. `again` plays it once more. */
  const ended = (played: boolean, again?: () => void) => {
    if (pending || !playing) return
    if (!played) return passOver(playing.item, playing.gesture)
    failed.clear()
    goOn(again)
  }

  /** What is playing cannot go on, or not yet. An item that a person asked for stays, with the player's own message. */
  const giveUp = async (cause?: unknown) => {
    if (!playing || pending) return
    const { item, source, start, gesture } = playing
    // a format that nothing here knows, or a picture that is damaged all through
    const unseen = cause instanceof Error && /No decodable video track(?:: (\S+))?|Video packet:/.exec(`${cause.cause} ${cause.message}`)
    if (source && unseen) {
      // The browser plays it: a song saved as a film, or a mov whose picture Safari can know
      const own = { ...item, audio: extension(item.name) !== 'MOV' }
      const [said, format] = unseen
      if (said !== 'No decodable video track' && (own.audio || !isAppleWebKit())) notify('Could not show the picture of “' + item.name + '”' + (format && format !== 'none' ? ' (' + format.toUpperCase() + ')' : '') + '.')
      return setPlaying({ ...playing, item: own, source: undefined, start: start && startOf(own) })
    }
    const sequence = ticket.current
    const again = !!item.url && await isOffline()
    if (sequence !== ticket.current) return
    if (again) void latest.current.play(item, undefined, true, gesture)
    else if (gesture) failed.add(item.id)
    else latest.current.passOver(item)
  }

  const setSleepTimer = (timer: SleepTimer | null) => {
    // a player lets go of a time a minute after it has passed, but what comes next can take longer to open
    if (timer || !pending || !isOver(sleepTimer)) setTimer(timer)
  }

  const close = () => {
    cancel()
    setPlaying(undefined)
    setExpanded(false)
    setShowQueue(false)
  }

  return {
    playing, pending, offline, current, previous, next, repeat, setRepeat, sleepTimer, setSleepTimer,
    expanded, setExpanded, beside, setBeside, showQueue, setShowQueue,
    play, open, cancel, select, ended, giveUp, close, remember, addSubtitles,
  }
}

export type Playback = ReturnType<typeof usePlayback>
