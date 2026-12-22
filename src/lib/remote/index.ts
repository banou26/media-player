// A player in one document, driven from another, with nothing about messages in sight.
//
//   in the document that renders the player:      <MediaPlayer expose />      or  exposePlayer(media)
//   in the document that frames it:               const player = mediaPlayer(iframe, { origin })
//                                                 await player.ready
//                                                 player.play(); player.currentTime = 30
//
// `mediaPlayer` hands back a `PlayerMedia`: the same shape `MediaPlayer` itself drives, so an
// embedder can read it, move it, listen to it, or hand it to a `<MediaPlayer media={player}>` of its
// own. osra carries the calls; the properties stay synchronous by mirroring the far side's snapshot,
// which is the only shape that satisfies a synchronous media over an asynchronous boundary.

import type { Message, ReceiveHandler, Remote, Transport } from 'osra'
import type { MediaChapter } from '../engine'
import type { SleepTimer } from '../react/hooks/use-sleep-timer'
import type { PlayerMedia } from '../react/media'
import type { Callable, PlayerEvent, PlayerService, PlayerSnapshot, PlayerUpdate, RemoteExternalSubtitleTrack, Writable } from './protocol'

import { expose } from 'osra'

import { MAX_EXTERNAL_SUBTITLE_BYTES, MAX_EXTERNAL_SUBTITLE_TRACKS } from '../utils/external-subtitles'
import { CALLABLE, DEFAULT_PLAYER_ID, EMPTY_SNAPSHOT, PLAYER_CHANNEL, PLAYER_EVENTS, SERVED_EVENTS, snapshotOf, syncEventsFor, toTimeRanges, WRITABLE } from './protocol'

export type { PlayerEvent, PlayerSnapshot, PlayerUpdate, RemoteExternalSubtitleTrack } from './protocol'
export { DEFAULT_PLAYER_ID, PLAYER_CHANNEL, PLAYER_EVENTS, SERVED_EVENTS } from './protocol'

const STEP_SETTINGS = [
  ['previousEpisode', 'onPreviousEpisode'],
  ['nextEpisode', 'onNextEpisode'],
  ['sourceSwitch', 'onSourceSwitch'],
  ['browseSubtitles', 'onBrowseSubtitles'],
] as const
type StepSettingName = typeof STEP_SETTINGS[number][0]
type StepCallbackName = typeof STEP_SETTINGS[number][1]
type StepSettingValue = boolean | string | null
const STEP_SETTING_CALLBACKS = Object.fromEntries(STEP_SETTINGS) as Record<StepSettingName, StepCallbackName>
const isStepSetting = (name: string): name is StepSettingName => Object.hasOwn(STEP_SETTING_CALLBACKS, name)
/** What a mirror reads as the far player last said it, and not as it was set. */
const SAID = ['endingOffered', 'autoplayNext', 'sleepTimer'] as const

/** How long a peer has to answer its handshake before the mirror stops waiting on it and moves on. */
const HANDSHAKE_MS = 10_000
/** How many embedders one player will report to, per id. A page needs one; the cap is there so a peer cannot grow the set without bound. */
/**
 * How long `autoplay` waits for the far player to actually start before calling it refused.
 *
 * It is a bound on a refusal that announces nothing, not on buffering: a player that starts answers
 * with its own `playing` and settles the wait immediately, however long the source took.
 */
const PLAY_CONFIRM_MS = 1_500

const notStartedError = () =>
  new DOMException('the far player did not start playing', 'NotAllowedError')

const MAX_SUBSCRIBERS = 8
/** How many distinct player ids one channel will hold. The id comes from the peer, so it is bounded too. */
const MAX_PLAYERS = 32

/**
 * Where a player serves from, and to whom.
 *
 * With nothing given it serves the window that FRAMES this document, and only that window: a tab is
 * full of frames, and a player that answered whichever of them asked first would be anyone's.
 * `origin` narrows the embedder further when it is known; left unset, the player serves the framing
 * window whatever its origin, so what it serves (its snapshot, `currentSrc` included) reaches any
 * page that embeds it. `transport` replaces all of that for an unusual topology (a worker, a port
 * the two sides already share). `channel` is what separates this from other osra traffic on the same
 * window, and both sides must agree on it.
 */
export type ExposePlayerOptions = {
  /**
   * Which player this is, for a document that serves more than one: an embedder asks for it by the
   * same id. Defaults to `DEFAULT_PLAYER_ID`, so a document with one player never says it.
   *
   * Serving the same id twice REPLACES it, which is how a player that switches media is followed;
   * two different ids are two players and neither disturbs the other.
   */
  id?: string
  transport?: Transport
  /**
   * The embedder's origin, when it is known: what is served reaches nobody else.
   *
   * Two calls naming different origins are two channels, and both answer on the same wire, so a
   * document that serves one embedder openly and another narrowly should give them different
   * `channel` names rather than relying on the origin to separate them.
   */
  origin?: string
  channel?: string
  /**
   * Stops serving this media, exactly as the returned teardown does, AND closes the channel it was
   * served on, which is the only thing that ever does.
   *
   * A teardown deliberately does not: a document that swaps a media removes one and adds the next,
   * and a channel that closed in between would drop every embedder listening to the others.
   */
  signal?: AbortSignal
  /** What `<MediaPlayer expose>` serves beside its media. A document serving a bare element leaves it out. */
  player?: ServedPlayer
}

/**
 * The player around a served media, as `<MediaPlayer expose>` passes it: its chapters and whether it offers to skip its
 * last ending, sent with every snapshot and announced on its `chapterschange`, and its fullscreen, which a mirror made
 * with `fullscreen: true` takes over. While one has it, `onHostFullscreen` is told the state that mirror sets, and null
 * once none has it; the player then dispatches `fullscreenrequest` for each press of its fullscreen, which reaches the
 * mirror. `onEndingOffered` is told what a mirror sets on `endingOffered`.
 *
 * `autoplayNext` is the state of its "Autoplay next episode" switch, null while it shows none, and it raises
 * `autoplaynextchange` after each change. `onAutoplayNext` is told the state a mirror last set for its id, at serve
 * and on each write, and null once no mirror listens to the id any more. `sleepTimer`, `sleeptimerchange` and
 * `onSleepTimer` are the same for its sleep timer, with undefined for none, since null is a timer that is off.
 * `controlsVisible` is only told, on `controlsvisiblechange`.
 */
export type ServedPlayer = EventTarget & {
  readonly chapters: MediaChapter[]
  readonly endingOffered: boolean
  readonly autoplayNext: boolean | null
  readonly sleepTimer?: SleepTimer | null
  readonly controlsVisible?: boolean
  onHostFullscreen: (active: boolean | null) => void
  onEndingOffered: (offered: boolean) => void
  onAutoplayNext: (on: boolean | null) => void
  onSleepTimer?: (sleepTimer: SleepTimer | null | undefined) => void
  onPreviousEpisode?: (step: boolean | string | null | undefined) => void
  onNextEpisode?: (step: boolean | string | null | undefined) => void
  onSourceSwitch?: (sourceSwitch: boolean | string | null | undefined) => void
  onBrowseSubtitles?: (browseSubtitles: boolean | string | null | undefined) => void
  onExternalSubtitles?: (tracks: RemoteExternalSubtitleTrack[] | null) => void
  onProvideExternalSubtitle?: (trackId: string, content: string | null, error?: string) => void
  onSelectExternalSubtitle?: (trackId: string) => void
  onBlurMenus?: () => void
}

/**
 * Serve `media` to this document's embedder. Returns the teardown for THIS media.
 *
 * A plain function rather than a controller object, unlike the engine's, because the caller is
 * almost always a React effect and this is exactly what one returns.
 *
 * The channel to the embedder lives for the document's life and is opened once; what `exposePlayer`
 * does is put a media on it. Tearing down and calling it again with the next media (which is what
 * `<MediaPlayer expose>` does whenever its media changes) swaps the media on the same channel, so an
 * embedder's mirror follows the switch as an element would report it: `emptied`, then the new media's
 * state. An embedder never has to reconnect.
 *
 * Two calls that name a different `origin` or `channel` are two channels. A caller that supplies its
 * own `transport` gets a channel of its own, which its teardown closes.
 *
 * Safe to call in a document nobody frames: it serves nobody and returns at once.
 */
export const exposePlayer = (media: PlayerMedia, options: ExposePlayerOptions = {}): (() => void) => {
  // validated on every call, whatever the topology: an option this refuses is a mistake in the
  // caller, and finding it only in a framed document would mean finding it only in production
  refuseBadOrigin(options.origin)
  const framed = typeof window !== 'undefined' && window.parent !== window
  if (!options.transport && !framed) return () => {}

  return channelFor(options).serve(media, options)
}

type Channel = { serve: (media: PlayerMedia, options: ExposePlayerOptions) => () => void }

/**
 * One channel per (transport, channel name, origin), for as long as the document has anything on it.
 *
 * Everything a document serves goes over that one connection: a player that switched sources ten
 * times has spoken to its embedder once, and two players are two ids on it rather than two
 * connections. Keyed on the ORIGIN too, since that is what the channel was opened with and a caller
 * that narrows it later means a different channel, not the old one silently reused.
 *
 * It is never closed by a teardown, only by a `signal`: a media going away is the ordinary case (a
 * switch removes one and adds the next), and closing on the way through would drop every embedder
 * between the two.
 */
const channels = new WeakMap<object, Map<string, Channel>>()
/** the default parent transport has no object to key on, and there is one document */
const parentChannels = new Map<string, Channel>()

const channelFor = (options: ExposePlayerOptions): Channel => {
  const name = options.channel ?? PLAYER_CHANNEL
  const transport = options.transport
  const at = `${name}|${options.origin ?? '*'}`
  const byTransport = transport
    ? channels.get(transport as object) ?? (channels.set(transport as object, new Map()), channels.get(transport as object)!)
    : parentChannels
  const existing = byTransport.get(at)
  if (existing) return existing

  // Every player this document serves, and who is listening to each. One channel and one osra
  // connection for the document, however many players it has: a second player must not take the
  // first's embedder away, which is what one shared `current` did.
  const medias = new Map<string, PlayerMedia>()
  const players = new Map<string, ServedPlayer>()
  const ports = new Map<string, Set<MessagePort>>()
  const listeners = (id: string) => ports.get(id) ?? ports.set(id, new Set()).get(id)!
  // the ports whose mirror took the player's fullscreen over, and the state they last set
  const hosts = new Map<string, Set<MessagePort>>()
  const hostActive = new Map<string, boolean>()
  const tellHost = (id: string) => players.get(id)?.onHostFullscreen(hosts.get(id)?.size ? hostActive.get(id) ?? false : null)
  // Kept per id rather than per player, since a document that puts up a player per file serves each under the same
  // id, and the next one has to show the switch without the embedder writing it again.
  const autoplayNext = new Map<string, boolean>()
  const tellAutoplayNext = (id: string) => players.get(id)?.onAutoplayNext(autoplayNext.get(id) ?? null)
  const sleepTimers = new Map<string, SleepTimer | null>()
  const tellSleepTimer = (id: string) => players.get(id)?.onSleepTimer?.(sleepTimers.get(id))
  const stepSettings = new Map<StepSettingName, Map<string, StepSettingValue>>(
    STEP_SETTINGS.map(([name]) => [name, new Map()]),
  )
  const tellStep = (id: string, name: StepSettingName) => {
    const map = stepSettings.get(name)!
    players.get(id)?.[STEP_SETTING_CALLBACKS[name]]?.(map.has(id) ? map.get(id) : undefined)
  }
  const externalSubtitles = new Map<string, RemoteExternalSubtitleTrack[]>()
  const tellExternalSubtitles = (id: string) => players.get(id)?.onExternalSubtitles?.(externalSubtitles.get(id) ?? null)
  const drop = (id: string, port: MessagePort) => {
    ports.get(id)?.delete(port)
    if (hosts.get(id)?.delete(port)) tellHost(id)
    if (!ports.get(id)?.size) {
      if (autoplayNext.delete(id)) tellAutoplayNext(id)
      if (sleepTimers.delete(id)) tellSleepTimer(id)
      for (const [name, map] of stepSettings) {
        if (map.delete(id)) tellStep(id, name)
      }
      if (externalSubtitles.delete(id)) tellExternalSubtitles(id)
    }
    try { port.onmessage = null; port.close() } catch {}
  }
  const post = (id: string, update: PlayerUpdate, to: Iterable<MessagePort> = listeners(id)) => {
    for (const port of [...to]) {
      // posting to a port whose peer is gone is silently dropped, which is exactly what a vanished
      // embedder deserves; a port that throws is one this document already closed
      try { port.postMessage(update) } catch { drop(id, port) }
    }
  }
  const snapshotAt = (id: string) => {
    const media = medias.get(id)
    const around = players.get(id)
    return media ? snapshotOf(media, around) : undefined
  }
  const announce = (id: string, event: PlayerEvent, detail?: { trackId: string }) => {
    // a press of the fullscreen is for the mirrors that took it over: another one toggling too would undo it
    const to = event === 'fullscreenrequest' ? hosts.get(id) : ports.get(id)
    // nobody listening is the ordinary case for a player nobody mirrors, and `timeupdate` alone is
    // four snapshots a second for the life of the document
    if (!to?.size) return
    const snapshot = snapshotAt(id)
    if (snapshot) post(id, detail ? { event, snapshot, detail } : { event, snapshot }, to)
  }

  const service: PlayerService = {
    subscribe: (id, port, options) => {
      // The peer's arguments, so they are checked: osra revives a plain object as a plain object and
      // a function as a callable, and either would sit in this set being posted to for ever.
      // Refused LOUDLY: a mirror whose subscribe was dropped in silence waits for ever, and a caller
      // cannot tell that from a player that has not mounted.
      if (typeof id !== 'string') throw new TypeError('a player id must be a string')
      if (typeof MessagePort !== 'undefined' && !(port instanceof MessagePort)) throw new TypeError('subscribe takes a MessagePort')
      // The id is the peer's, so an unknown one may only be registered while there is room for it
      if (!ports.has(id) && ports.size >= MAX_PLAYERS) throw new RangeError('too many players on this channel')
      const set = listeners(id)
      if (set.size >= MAX_SUBSCRIBERS) throw new RangeError('too many embedders for this player')
      set.add(port)
      const fullscreen = (options as { fullscreen?: unknown } | undefined)?.fullscreen
      if (typeof fullscreen === 'boolean') {
        ;(hosts.get(id) ?? hosts.set(id, new Set()).get(id)!).add(port)
        hostActive.set(id, fullscreen)
        tellHost(id)
      }
      // A mirror says goodbye on its own port when it closes, and the port is dropped here. Without
      // it a closed mirror's port stays in this set for the document's life and every event is
      // posted to it, one more dead port per mirror that ever connected.
      port.onmessage = () => drop(id, port)
      port.start?.()
      // The state as of NOW, after this port is in the set, so nothing raised between a subscribe and
      // its answer is missed. Nothing at all when no player has that id: the mirror waits, and hears
      // this the moment one is served.
      const snapshot = snapshotAt(id)
      if (snapshot) post(id, { event: 'loadstart', snapshot }, [port])
    },
    set: (id, name, value) => {
      if (name === 'fullscreen') {
        // only for an id a mirror took over: the id is the peer's, and the map would otherwise grow with it
        if (typeof value !== 'boolean' || !hosts.get(id)?.size) return
        hostActive.set(id, value)
        tellHost(id)
        return
      }
      if (name === 'endingOffered') {
        if (typeof value === 'boolean') players.get(id)?.onEndingOffered(value)
        return
      }
      if (name === 'autoplayNext') {
        // only for an id a mirror listens to, which bounds the map, and is what clears it again
        if (typeof value !== 'boolean' || !ports.get(id)?.size) return
        autoplayNext.set(id, value)
        tellAutoplayNext(id)
        return
      }
      if (name === 'sleepTimer') {
        if (!isSleepTimer(value) || !ports.get(id)?.size) return
        sleepTimers.set(id, value)
        tellSleepTimer(id)
        return
      }
      if (isStepSetting(name)) {
        if ((typeof value !== 'boolean' && typeof value !== 'string' && value !== null) || !ports.get(id)?.size) return
        stepSettings.get(name)!.set(id, value)
        tellStep(id, name)
        return
      }
      const media = medias.get(id)
      if (!media || !WRITABLE.includes(name)) return
      try { (media as unknown as Record<Writable, unknown>)[name] = value } catch {}
    },
    setExternalSubtitles: (id, tracks) => {
      if (typeof id !== 'string' || !ports.get(id)?.size || !Array.isArray(tracks)) return
      const normalized: RemoteExternalSubtitleTrack[] = []
      for (const item of tracks) {
        if (normalized.length >= MAX_EXTERNAL_SUBTITLE_TRACKS) break
        if (!item || typeof item !== 'object') continue
        const { id: trackId, language, label, format, content } = item as Partial<RemoteExternalSubtitleTrack>
        if (typeof trackId !== 'string' || typeof language !== 'string' || typeof label !== 'string') continue
        if (format !== 'srt' && format !== 'vtt' && format !== 'ass') continue
        if (typeof content === 'string' && content.length > MAX_EXTERNAL_SUBTITLE_BYTES) continue
        normalized.push({
          id: trackId,
          language,
          label,
          format,
          ...(typeof content === 'string' ? { content } : {}),
        })
      }
      externalSubtitles.set(id, normalized)
      tellExternalSubtitles(id)
    },
    provideExternalSubtitle: (id, trackId, content, error) => {
      if (typeof id !== 'string' || typeof trackId !== 'string' || !ports.get(id)?.size) return
      if (content !== null && typeof content !== 'string') return
      if (error !== undefined && typeof error !== 'string') return
      if (typeof content === 'string' && content.length > MAX_EXTERNAL_SUBTITLE_BYTES) {
        players.get(id)?.onProvideExternalSubtitle?.(trackId, null, 'External subtitle exceeds size limit')
        return
      }
      players.get(id)?.onProvideExternalSubtitle?.(trackId, content, error)
    },
    selectExternalSubtitle: (id, trackId) => {
      if (typeof id !== 'string' || typeof trackId !== 'string' || !ports.get(id)?.size) return
      players.get(id)?.onSelectExternalSubtitle?.(trackId)
    },
    blurMenus: (id) => {
      if (typeof id !== 'string' || !ports.get(id)?.size) return
      players.get(id)?.onBlurMenus?.()
    },
    call: async (id, name) => {
      const media = medias.get(id)
      if (!media || !CALLABLE.includes(name)) return
      try {
        if (name === 'play') await media.play()
        else if (name === 'pause') media.pause()
        else media.load?.()
      } finally {
        // What the call ACTUALLY did, whether it threw or not.
        //
        // An embedder writes its mirror optimistically when it calls, exactly as an element does, and
        // then waits for events to correct it. A play that is refused fires no event at all, so
        // without this the mirror is left believing it is playing, stops asking, and the far video
        // sits paused for ever while seeks keep landing on it. Worse, a player whose `play()`
        // RESOLVES without starting (a wrapper that swallows the refusal) is invisible to a promise
        // and visible here. Measured against stub's watch party, 2026-09-07.
        announce(id, 'timeupdate')
      }
    },
  }

  const controller = new AbortController()
  // NOT registered on `options.signal` here: the serve below registers its own listener that says
  // `emptied` first and closes after, and a second listener racing it dropped the ports before that
  // last word could leave.
  controller.signal.addEventListener('abort', () => {
    byTransport.delete(at)
    for (const [player, set] of ports) for (const port of [...set]) drop(player, port)
    ports.clear()
    medias.clear()
    players.clear()
  }, { once: true })

  expose<unknown>(service, {
    transport: options.transport ?? { emit: window.parent, receive: fromWindowOnly(() => window.parent, options.origin) },
    origin: options.origin,
    key: name,
    unregisterSignal: controller.signal,
  })

  const channel: Channel = {
    serve: (media, served) => {
      const player = served.id ?? DEFAULT_PLAYER_ID
      const around = served.player
      const handlers = [
        ...PLAYER_EVENTS.map(event => [media, event] as const),
        ...around ? SERVED_EVENTS.map(event => [around, event] as const) : [],
      ].map(([target, event]) => [target, event, (ev: Event) => {
        if (medias.get(player) !== media) return
        // the viewer's flip is what the next player under this id starts in
        if (event === 'autoplaynextchange' && autoplayNext.has(player) && typeof around?.autoplayNext === 'boolean') {
          autoplayNext.set(player, around.autoplayNext)
        }
        if (event === 'sleeptimerchange' && sleepTimers.has(player) && around?.sleepTimer !== undefined) {
          sleepTimers.set(player, around.sleepTimer)
        }
        const rawDetail = event === 'subtitleloadrequest' ? (ev as { detail?: unknown }).detail : undefined
        const detail = rawDetail && typeof rawDetail === 'object' && typeof (rawDetail as { trackId?: unknown }).trackId === 'string'
          ? { trackId: (rawDetail as { trackId: string }).trackId }
          : undefined
        announce(player, event, detail)
      }] as const)
      for (const [target, event, handler] of handlers) target.addEventListener(event, handler)
      const replaced = medias.has(player)
      const previous = players.get(player)
      if (previous && previous !== around) {
        previous.onHostFullscreen(null)
        for (const [, cb] of STEP_SETTINGS) previous[cb]?.(undefined)
        previous.onExternalSubtitles?.(null)
      }
      medias.set(player, media)
      if (around) players.set(player, around)
      else players.delete(player)
      tellHost(player)
      if (autoplayNext.has(player)) tellAutoplayNext(player)
      if (sleepTimers.has(player)) tellSleepTimer(player)
      for (const [name, map] of stepSettings) {
        if (map.has(player)) tellStep(player, name)
      }
      if (externalSubtitles.has(player)) tellExternalSubtitles(player)
      // the switch, told the way an element tells it: what was there is gone, and here is the new
      // one's state, ready to be synced from
      if (replaced) post(player, { event: 'emptied', snapshot: { ...EMPTY_SNAPSHOT } })
      for (const event of syncEventsFor(snapshotAt(player)!)) announce(player, event)
      const stop = () => {
        for (const [target, event, handler] of handlers) target.removeEventListener(event, handler)
        if (medias.get(player) !== media) return
        // over with the one that ended, or the next one under the id would stop at its own end
        if (media.ended && sleepTimers.get(player) === 'episode') sleepTimers.set(player, null)
        medias.delete(player)
        if (around && players.get(player) === around) {
          players.delete(player)
          around.onHostFullscreen(null)
          for (const [, cb] of STEP_SETTINGS) around[cb]?.(undefined)
          around.onExternalSubtitles?.(null)
        }
        post(player, { event: 'emptied', snapshot: { ...EMPTY_SNAPSHOT } })
      }
      // this call's own signal stops this media AND closes the channel: it is the release for the
      // connection, which nothing else closes
      const release = () => { stop(); controller.abort() }
      if (served.signal) {
        if (served.signal.aborted) release()
        else served.signal.addEventListener('abort', release, { once: true })
      }
      return stop
    },
  }
  byTransport.set(at, channel)
  return channel
}

/** The properties an embedder may write. Everything else mirrors the far side and is read-only. */
type Mirrored = Omit<PlayerMedia, Writable>

/**
 * A player in another document, as a media of this one.
 *
 * Everything the mirror carries is present, unlike `PlayerMedia`, where most of it is optional
 * because a media may not implement it: the mirror always answers, from a snapshot that always has
 * every field. So a consumer reads `player.buffered.length` rather than `player.buffered?.length`.
 */
export type MediaPlayerHandle =
  & { readonly [K in keyof Mirrored]: Mirrored[K] }
  & Readonly<Required<Pick<PlayerMedia, 'src' | 'currentSrc' | 'ended' | 'buffered' | 'seekable' | 'error' | 'videoWidth' | 'videoHeight'>>>
  & Required<Pick<PlayerMedia, Writable>>
  & {
    /** The far player's chapters, empty for a bare element. A `chapterschange` event follows each change. */
    readonly chapters: MediaChapter[]
    /**
     * With the `fullscreen` option, whether this page shows the far player fullscreen: its button and its `'player'`
     * shortcuts follow it. Set it on every change. Without the option it stays here.
     */
    fullscreen: boolean
    /**
     * Whether the far `<MediaPlayer expose>` offers to skip its last ending, as it last said. Set it to false to have
     * that offer taken away, for a page with something of its own in that corner, and to true to have it back; a
     * mirror's `destroy()` leaves it as it is, and the next player in that document starts out offering.
     *
     * Unlike every other write here this one does NOT move the mirror: a read answers what the far player reports,
     * from after its render, with a `chapterschange` event following each change. So a false here means the offer is
     * off the far screen, and a player that cannot take it (a bare element, a version older than this) stays true.
     */
    endingOffered: boolean
    /**
     * The far `<MediaPlayer expose>`'s "Autoplay next episode" switch, as it last said: null while it shows none. Set a
     * boolean to have it show the switch in that state, for a page that plays the next episode itself and keeps the
     * setting; the player plays nothing next and saves nothing. The far document keeps what was set for this player's
     * id while any mirror of it is open, and shows it on every player it serves under that id, so a page that puts up
     * a player per file needs to set it once. A viewer's flip there is kept the same way.
     *
     * Like `endingOffered`, a write does NOT move the mirror: a read answers what the far player reports, with an
     * `autoplaynextchange` event following each change, so it stays null for a bare element or a version older than
     * this. Nothing but a boolean is sent.
     */
    autoplayNext: boolean | null
    /**
     * The far `<MediaPlayer expose>`'s sleep timer, as it last said: when it pauses, `'episode'` for the end of this
     * one, null while it is off, and undefined while it offers none, as for a bare element or a version older than this.
     * A page that plays the next episode itself reads it on `ended`, and plays none on `'episode'`.
     *
     * Set and kept as `autoplayNext` is, with a `sleeptimerchange` event following each change: null offers a timer that
     * is off, and it stays offered while a mirror of this player's id is open.
     */
    sleepTimer: SleepTimer | null | undefined
    /**
     * Whether the far `<MediaPlayer expose>`'s controls and title are on the screen, with a `controlsvisiblechange` event
     * following each change, for a page that draws something of its own over the player and hides it along with them. True
     * for a bare element or a version older than this.
     */
    readonly controlsVisible: boolean
    /**
     * Previous episode control shown by the far `<MediaPlayer expose>`. `true` shows with default label,
     * a string shows with that tooltip title, and `false` or `null` hides it. Clicking emits `previousrequest`.
     */
    previousEpisode: boolean | string | null
    /**
     * Next episode control shown by the far `<MediaPlayer expose>`. `true` shows with default label,
     * a string shows with that tooltip title, and `false` or `null` hides it. Clicking emits `nextrequest`.
     */
    nextEpisode: boolean | string | null
    /**
     * Source switch control shown by the far `<MediaPlayer expose>`. `true` shows with default label,
     * a string shows with that tooltip title, and `false` or `null` hides it. Clicking emits `sourceswitchrequest`.
     */
    sourceSwitch: boolean | string | null
    /**
     * Subtitle search action shown in the far `<MediaPlayer expose>` subtitle menu. `true` shows with default
     * label, a string shows that label, and `false` or `null` hides it. Clicking emits `subtitlesbrowserequest`.
     */
    browseSubtitles: boolean | string | null
    /**
     * External subtitle tracks offered to the far `<MediaPlayer expose>`, persisted per player id while
     * any mirror listens.
     */
    externalSubtitles: RemoteExternalSubtitleTrack[]
    /** Updates the remote external subtitle tracks on the far player. */
    setExternalSubtitles: (tracks: RemoteExternalSubtitleTrack[]) => void
    /** Resolves or rejects a pending `subtitleloadrequest` emitted for `trackId`. */
    provideExternalSubtitle: (trackId: string, content: string | null, error?: string) => void
    /** Selects and activates an external subtitle track by id on the far player. */
    selectExternalSubtitle: (trackId: string) => void
    /** Dismisses any open menus (Settings, Subtitles, Errors) on the far `<MediaPlayer expose>`. */
    blurMenus: () => void
    /**
     * Settles once the far side has first answered with its state; reads before that answer the
     * empty defaults. Stays pending for as long as nobody answers, and rejects with an AbortError on
     * `destroy()` or when `signal` aborts.
     *
     * Nobody answering covers more than an embed with no player in it: a `MessagePort` whose peer has
     * gone raises no event, so a mirror on a dead transport cannot tell that from a slow one. Bound
     * the wait rather than expecting it to end by itself, with `signal` for the player's whole
     * lifetime or `Promise.race` for the wait alone.
     */
    readonly ready: Promise<void>
    /**
     * Start playing, muting first if that is what the far document requires, and say which happened.
     *
     * `play()` runs under the FAR document's autoplay policy, and no message carries a user gesture
     * across a frame boundary: however deliberately somebody clicked over here, an unmuted element in
     * a document nobody has touched refuses to start. Muted playback is always permitted, so this
     * tries honestly first and falls back rather than leaving the player stopped.
     *
     * `muted` in the result is what the player ended up as, so an app that gets `true` can offer the
     * viewer a way to turn sound on. That click is itself the gesture the document was missing, and
     * clearing `muted` afterwards needs no permission from anyone.
     *
     * If muted playback is refused too, the FIRST error is what rejects, since a policy refusal says
     * more than whatever the retry hit, and the player is left unmuted as it was found.
     */
    autoplay: () => Promise<{ muted: boolean }>
    /** stop mirroring and release the channel; the far player keeps playing */
    destroy: () => void
  }

/**
 * Where the far player is.
 *
 * `target` is the iframe that holds it, in the common case. A `Window` covers a frame reached some
 * other way, and any osra transport (a `MessagePort` the two sides already share, a worker) is taken
 * as it is.
 *
 * `origin` is the far side's, when the embedder knows it: both a filter on what is heard and the only
 * origin spoken to. Left unset, whatever origin answers FIRST is pinned for the connection's life and
 * everything after is posted to it, so a frame that later navigates elsewhere is neither heard nor
 * told anything.
 */
export type MediaPlayerHandleOptions = {
  /**
   * Which player to mirror, when the far document serves more than one. Defaults to
   * `DEFAULT_PLAYER_ID`. An id nothing is serving is not an error: `ready` simply stays pending until
   * something serves it, which is how an embedder waits for a player that has not mounted yet.
   */
  id?: string
  /** the far side's origin, e.g. `https://torrent.fkn.app`; a url with a path is refused */
  origin?: string
  /** must match the player's; see `PLAYER_CHANNEL` */
  channel?: string
  /** closes the mirror: `ready` rejects with an AbortError and nothing more is heard */
  signal?: AbortSignal
  /**
   * Take the far player's fullscreen over, when it is a `<MediaPlayer expose>`: its button, `f` and double click then
   * call no `requestFullscreen` and fire one `fullscreenrequest` on the handle each, inside the press's activation,
   * and show the handle's `fullscreen`. Released on `destroy()`. A bare element ignores it.
   */
  fullscreen?: boolean
}

/**
 * One connection per target, however many players an embedder mirrors over it.
 *
 * Symmetric with the serving side: a document serves N players over one osra connection, and an
 * embedder mirrors N of them over one too. Two mirrors on the same iframe each opening their own
 * connection would put two osra endpoints on one transport, which over a MessagePort is two readers
 * of one queue.
 */
type Subscriber = {
  id: string
  update: (update: PlayerUpdate) => void
  /** the connection was replaced: whatever was asked of the old one will never be answered */
  reset: () => void
  port?: MessagePort
  /** the fullscreen state to take the player's fullscreen over with, for a mirror that does */
  fullscreen?: () => boolean
}

type Link = {
  attach: (subscriber: Subscriber) => () => void
  set: (
    id: string,
    name: Writable | 'fullscreen' | 'endingOffered' | 'autoplayNext' | 'sleepTimer' | 'previousEpisode' | 'nextEpisode' | 'sourceSwitch' | 'browseSubtitles',
    value: number | boolean | string | null,
  ) => Promise<unknown> | undefined
  setExternalSubtitles: (id: string, tracks: RemoteExternalSubtitleTrack[]) => Promise<unknown> | undefined
  provideExternalSubtitle: (id: string, trackId: string, content: string | null, error?: string) => Promise<unknown> | undefined
  selectExternalSubtitle: (id: string, trackId: string) => Promise<unknown> | undefined
  blurMenus: (id: string) => Promise<unknown> | undefined
  call: (id: string, name: Callable) => Promise<void>
}

const links = new WeakMap<object, Map<string, Link>>()

const linkTo = (target: HTMLIFrameElement | Window | Transport, options: MediaPlayerHandleOptions): Link => {
  const channel = options.channel ?? PLAYER_CHANNEL
  const at = `${channel}|${options.origin ?? '*'}`
  const byTarget = links.get(target as object) ?? (links.set(target as object, new Map()), links.get(target as object)!)
  const existing = byTarget.get(at)
  if (existing) return existing

  // built here rather than inside the loop below, so an unusable target (an iframe with no window
  // yet) is refused from the call that made it and not from a promise nobody is holding
  const transport = transportTo(target, options.origin)
  const subscribers = new Set<Subscriber>()
  const controller = new AbortController()
  let service: Remote<PlayerService> | undefined

  const unhook = (subscriber: Subscriber) => {
    // the far side drops the port on any message; without it a closed mirror's port is posted to for
    // the player document's life
    try { subscriber.port?.postMessage('close') } catch {}
    try { subscriber.port?.close() } catch {}
    subscriber.port = undefined
  }

  const hook = async (subscriber: Subscriber) => {
    unhook(subscriber)
    const { port1, port2 } = new MessageChannel()
    subscriber.port = port1
    port1.onmessage = ({ data }: MessageEvent<PlayerUpdate>) => { if (!controller.signal.aborted) subscriber.update(data) }
    // A peer that connects and then stops answering must not wedge the loop: osra leaves this
    // pending for ever if the far document was navigated away mid-handshake, and the next peer would
    // never be reached. A refusal lands here too, and takes the port with it, but not the port that
    // the next peer was given meanwhile.
    const fullscreen = subscriber.fullscreen
    await withDeadline(() => fullscreen
      ? service!.subscribe(subscriber.id, port2, { fullscreen: fullscreen() })
      : service!.subscribe(subscriber.id, port2)).catch(error => {
      if (subscriber.port === port1) unhook(subscriber)
      throw error
    })
  }

  const close = () => {
    controller.abort()
    for (const subscriber of subscribers) unhook(subscriber)
    subscribers.clear()
    byTarget.delete(at)
  }

  ;(async () => {
    for await (const remote of expose<PlayerService>({}, {
      transport,
      origin: options.origin,
      key: channel,
      unregisterSignal: controller.signal,
    })) {
      if (controller.signal.aborted) return
      service = remote
      for (const subscriber of subscribers) subscriber.reset()
      // together, not one after another: serially, five players behind an unanswering peer would
      // spend five deadlines before the first of them heard anything
      await Promise.allSettled([...subscribers].map(subscriber => hook(subscriber)))
    }
    // the transport itself failed or was closed: nobody is coming
    service = undefined
    for (const subscriber of subscribers) subscriber.reset()
  })().catch(() => { service = undefined; for (const subscriber of subscribers) subscriber.reset() })

  const link: Link = {
    attach: subscriber => {
      subscribers.add(subscriber)
      if (service) hook(subscriber).catch(() => {})
      return () => {
        unhook(subscriber)
        subscribers.delete(subscriber)
        if (!subscribers.size) close()
      }
    },
    set: (id, name, value) => service?.set(id, name, value),
    setExternalSubtitles: (id, tracks) => service?.setExternalSubtitles?.(id, tracks),
    provideExternalSubtitle: (id, trackId, content, error) => service?.provideExternalSubtitle?.(id, trackId, content, error),
    selectExternalSubtitle: (id, trackId) => service?.selectExternalSubtitle?.(id, trackId),
    blurMenus: (id) => service?.blurMenus?.(id),
    call: async (id, name) => {
      if (!service) throw new DOMException('the remote player was closed', 'AbortError')
      await service.call(id, name)
    },
  }
  byTarget.set(at, link)
  return link
}

/**
 * Mirror a player another document is serving, as a media of this one.
 *
 * ```ts
 * const player = mediaPlayer(iframe, { origin: 'https://torrent.fkn.app' })
 * await player.ready
 * await player.play()
 * ```
 *
 * The handle is a `PlayerMedia`, so it can be read, written, listened to, or handed to a
 * `<MediaPlayer media={player}>` of this document's own. Reads answer synchronously from a mirror of
 * the far side's last snapshot; writes move that mirror at once and go out to be applied.
 *
 * A player document that loads anew is followed, and told again what was set here, its ending offer, autoplay switch and
 * sleep timer as its last player had them. Its position, volume and speed are its own, save for a position or a volume
 * that the document before it never took.
 *
 * Everything this document mirrors on one `target` shares one connection, so calling it once per
 * player is what you should do.
 *
 * `ready` may never settle: an embed that serves no player, or an id nobody serves, is silence, and
 * a transport whose peer has gone raises nothing. Bound it with `signal` or by racing it.
 *
 * @throws TypeError if `target` is an iframe with no window yet (append it to a document first), or
 * if `origin` is not a serialized origin.
 */
export const mediaPlayer = (
  target: HTMLIFrameElement | Window | Transport,
  options: MediaPlayerHandleOptions = {},
): MediaPlayerHandle => {
  refuseBadOrigin(options.origin)
  const controller = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal

  const playerId = options.id ?? DEFAULT_PLAYER_ID
  const state: PlayerSnapshot = { ...EMPTY_SNAPSHOT }
  const player = new EventTarget() as PlayerMedia & Record<string, unknown> & { ready: Promise<void>, destroy: () => void }
  const dispatch = (event: PlayerEvent, detail?: { trackId: string }) => {
    if (detail !== undefined) {
      player.dispatchEvent(typeof CustomEvent === 'function'
        ? new CustomEvent(event, { detail })
        : Object.assign(new Event(event), { detail }))
      return
    }
    player.dispatchEvent(new Event(event))
  }

  let settleReady!: () => void
  let failReady!: (reason: unknown) => void
  const ready = new Promise<void>((resolve, reject) => { settleReady = resolve; failReady = reject })
  ready.catch(() => {})
  const abortError = () => new DOMException('the remote player was closed', 'AbortError')

  // Anything awaiting the far side. osra rejects a pending call only when the connection is torn
  // down, and a document that was navigated away never sends a close, so a call made to a player
  // that has silently gone would hang for the life of the page. These are rejected when the mirror
  // is destroyed, and when a new connection supersedes the one they were made on.
  const inFlight = new Set<(reason: unknown) => void>()
  const settleAll = () => { for (const reject of [...inFlight]) reject(abortError()); inFlight.clear() }

  // Writes made before the far side answers move the mirror, and the first update would put them
  // back until the far side echoed them. Kept and re-applied over it instead.
  const pending = new Map<string, unknown>()
  // Everything else that was set, by the name of its property, as the viewer has left it since.
  const kept = new Map<string, unknown>()
  // Whether the far side has said anything about THIS player yet, which is what `ready` means: undefined
  // until it first has, and false while the page that did is replaced by one that has not.
  let answered: boolean | undefined
  let fullscreen = false
  let pauseCount = 0
  const pauseListeners = new Set<() => void>()
  const notePause = () => {
    pauseCount++
    for (const listener of Array.from(pauseListeners)) listener()
  }

  const link = linkTo(target, options)
  const detach = link.attach({
    id: playerId,
    fullscreen: options.fullscreen ? () => fullscreen : undefined,
    reset: () => { if (answered) answered = false; settleAll() },
    update: ({ event, snapshot, detail }) => {
      const first = !answered
      // another page than the one that answered before, and it knows nothing of what was set
      const loadedAnew = answered === false
      answered = true
      const before = { ...state }
      Object.assign(state, snapshot)
      // over with the one that ended, or the next one would stop at its own end
      if (before.ended && !state.ended && kept.get('sleepTimer') === 'episode') kept.set('sleepTimer', null)
      // read as it is sent again below, where the last page's player showed it
      if (loadedAnew) for (const name of SAID) {
        if (kept.has(name) && before[name] !== EMPTY_SNAPSHOT[name]) pending.set(name, kept.get(name))
      }
      // a write the far side has not taken yet is the caller's intent, and outranks what the far
      // side is still reporting, first snapshot or any later one
      for (const [name, value] of pending) (state as Record<string, unknown>)[name] = value
      // The viewer's own change, or the offer the next player starts out with. The empty switch and timer of a player that
      // has gone are no change: its page tells the next one what they were.
      if (!first) for (const name of SAID) {
        const gone = name !== 'endingOffered' && state[name] === EMPTY_SNAPSHOT[name]
        if (kept.has(name) && state[name] !== before[name] && !gone) kept.set(name, state[name])
      }
      if (loadedAnew) for (const [name, value] of new Map([...pending, ...kept])) player[name] = value
      // told as an element would tell it on load, so a store attached before this catches up
      const events = first ? syncEventsFor(state) : [event]
      // told for any update that changes them: a catch-up or a switch's `emptied` brings chapters with no word of them
      if (!events.includes('chapterschange') && JSON.stringify(state.chapters) !== JSON.stringify(before.chapters)) events.push('chapterschange')
      if (!events.includes('autoplaynextchange') && state.autoplayNext !== before.autoplayNext) events.push('autoplaynextchange')
      if (!events.includes('sleeptimerchange') && state.sleepTimer !== before.sleepTimer) events.push('sleeptimerchange')
      if (!events.includes('controlsvisiblechange') && state.controlsVisible !== before.controlsVisible) events.push('controlsvisiblechange')
      if (!first && event === 'pause') notePause()
      for (const each of events) dispatch(each, each === event ? detail : undefined)
      if (first) settleReady()
    },
  })

  const parentDoc = isFrame(target) ? target.ownerDocument : null
  const onParentPointerDown = (event: PointerEvent) => {
    if (event.composedPath().includes(target as EventTarget)) return
    if (answered && !signal.aborted) void link.blurMenus(playerId)?.catch(() => {})
  }
  if (parentDoc && !signal.aborted) parentDoc.addEventListener('pointerdown', onParentPointerDown, true)

  // A signal that aborts LATER comes through here; one that had already aborted before the call never
  // fires a listener at all, so it is checked once below. Either way `ready` cannot hang.
  const onAbort = () => {
    parentDoc?.removeEventListener('pointerdown', onParentPointerDown, true)
    detach()
    settleAll()
    failReady(abortError())
  }
  if (signal.aborted) queueMicrotask(onAbort)
  else signal.addEventListener('abort', onAbort, { once: true })

  const readable = <K extends keyof PlayerSnapshot>(name: K, map?: (value: PlayerSnapshot[K]) => unknown) =>
    Object.defineProperty(player, name, { get: () => map ? map(state[name]) : state[name], enumerable: true })
  for (const name of ['duration', 'paused', 'ended', 'seeking', 'readyState', 'src', 'currentSrc', 'error', 'videoWidth', 'videoHeight'] as const) readable(name)
  readable('buffered', toTimeRanges)
  readable('seekable', toTimeRanges)
  readable('chapters')

  // Writes move the mirror at once, so a read in the same tick sees them (the seek bar reads its own
  // write back), and go out to be applied for real. Before the far side has answered they still go
  // out once it has, in order. A write nobody can receive is dropped, never thrown from a setter.
  const after = (work: () => Promise<unknown> | unknown) =>
    ready.then(() => signal.aborted ? undefined : work()).catch(() => {})
  const send = (name: Parameters<Link['set']>[1], value: Parameters<Link['set']>[2]) => void after(async () => {
    await link.set(playerId, name, value)
    // cleared only once the far side has TAKEN it: cleared before the call, a snapshot arriving
    // in between (the far side's own `timeupdate`, say) would put the old value back and the
    // seek bar would jump home under the hand holding it. A page that has not answered yet may
    // have no player to take it
    if (answered && pending.get(name) === value) pending.delete(name)
  })
  for (const name of WRITABLE) {
    Object.defineProperty(player, name, {
      get: () => state[name],
      set: (value: number | boolean) => {
        ;(state as Record<Writable, unknown>)[name] = value
        pending.set(name, value)
        send(name, value)
      },
      enumerable: true,
    })
  }
  Object.defineProperty(player, 'fullscreen', {
    get: () => fullscreen,
    set: (value: boolean) => {
      fullscreen = !!value
      if (options.fullscreen) void after(() => link.set(playerId, 'fullscreen', fullscreen))
    },
    enumerable: true,
  })
  const keep: typeof send = (name, value) => {
    kept.set(name, value)
    send(name, value)
  }
  Object.defineProperty(player, 'endingOffered', {
    get: () => state.endingOffered,
    set: (value: boolean) => keep('endingOffered', value),
    enumerable: true,
  })
  Object.defineProperty(player, 'autoplayNext', {
    get: () => state.autoplayNext,
    set: (value: boolean | null) => { if (typeof value === 'boolean') keep('autoplayNext', value) },
    enumerable: true,
  })
  Object.defineProperty(player, 'sleepTimer', {
    get: () => state.sleepTimer,
    set: (value: unknown) => { if (isSleepTimer(value)) keep('sleepTimer', value) },
    enumerable: true,
  })
  Object.defineProperty(player, 'controlsVisible', { get: () => state.controlsVisible, enumerable: true })
  for (const [name] of STEP_SETTINGS) {
    Object.defineProperty(player, name, {
      get: () => kept.get(name) ?? null,
      set: (value: StepSettingValue) => { if (typeof value === 'boolean' || typeof value === 'string' || value === null) keep(name, value) },
      enumerable: true,
    })
  }
  const noTracks: RemoteExternalSubtitleTrack[] = []
  const updateExternalSubtitles = (tracks: RemoteExternalSubtitleTrack[]) => {
    if (!Array.isArray(tracks)) return
    const copy = tracks.map((track) => ({ ...track }))
    kept.set('externalSubtitles', copy)
    void after(() => link.setExternalSubtitles(playerId, copy))
  }
  Object.defineProperty(player, 'externalSubtitles', {
    get: () => kept.get('externalSubtitles') ?? noTracks,
    set: updateExternalSubtitles,
    enumerable: true,
  })
  player.setExternalSubtitles = updateExternalSubtitles
  player.provideExternalSubtitle = (trackId: string, content: string | null, error?: string) => {
    void after(() => link.provideExternalSubtitle(playerId, trackId, content, error))
  }
  player.selectExternalSubtitle = (trackId: string) => {
    void after(() => link.selectExternalSubtitle(playerId, trackId))
  }
  player.blurMenus = () => {
    if (!signal.aborted) void after(() => link.blurMenus(playerId))
  }

  const call = (name: Callable) => ready.then(() => {
    if (signal.aborted) throw abortError()
    const asked = link.call(playerId, name)
    return new Promise<void>((resolve, reject) => {
      inFlight.add(reject)
      asked.then(
        () => { inFlight.delete(reject); resolve() },
        error => { inFlight.delete(reject); reject(signal.aborted ? abortError() : error) },
      )
    })
  })
  // like an element's, `play` settles with the far side's own answer, so an autoplay refusal over
  // there rejects over here, and the mirror goes back to paused when it does
  player.play = () => { state.paused = false; return call('play').catch(error => { state.paused = true; throw error }) }

  // Ask the far side to play and confirm from its own events, listening BEFORE `play()` goes out:
  // the far side's `play`/`playing` routinely arrives before the RPC settles, and missing it made
  // `autoplay()` wait out PLAY_CONFIRM_MS and retry muted over a viewer pause in that window.
  const askToPlay = async () => {
    // read before `play()` writes its optimism over it
    const alreadyPlaying = !state.paused
    const pauseAtStart = pauseCount
    let heardPlay = false
    let settle: ((started: boolean) => void) | undefined
    let settled: Promise<boolean> | undefined
    let onPlay: (() => void) | undefined
    let onPause: (() => void) | undefined
    let onAbort: (() => void) | undefined
    const cleanup = () => {
      if (onPlay) {
        player.removeEventListener('playing', onPlay)
        player.removeEventListener('play', onPlay)
      }
      if (onPause) pauseListeners.delete(onPause)
      if (onAbort) signal.removeEventListener('abort', onAbort)
    }
    if (!alreadyPlaying) {
      settled = new Promise<boolean>(resolve => {
        settle = started => { cleanup(); resolve(started) }
      })
      onPlay = () => { heardPlay = true; settle?.(true) }
      onPause = () => settle?.(false)
      onAbort = () => settle?.(false)
      player.addEventListener('playing', onPlay)
      player.addEventListener('play', onPlay)
      pauseListeners.add(onPause)
      signal.addEventListener('abort', onAbort, { once: true })
    }
    let refusal: unknown
    try { await player.play() } catch (error) { refusal = error }
    if (alreadyPlaying) return { started: true, paused: false, refusal }
    const pausedSince = () => pauseCount !== pauseAtStart
    if (heardPlay || pausedSince() || signal.aborted) {
      cleanup()
      return { started: heardPlay && !pausedSince(), paused: pausedSince(), refusal }
    }
    // the far side's own word, not the promise's: a wrapper that resolves a refused play is common
    // enough that trusting the promise is what left followers paused for ever
    const timer = setTimeout(() => settle?.(!state.paused && !pausedSince()), PLAY_CONFIRM_MS)
    try {
      const started = await settled!
      return { started: started && !pausedSince(), paused: pausedSince(), refusal }
    } finally {
      clearTimeout(timer)
      cleanup()
    }
  }

  player.autoplay = async () => {
    const pauseAtStart = pauseCount
    const first = await askToPlay()
    if (first.started) return { muted: player.muted }
    // paused mid-attempt, already muted and still refused, or torn down: nothing left to trade away
    if (first.paused || pauseCount !== pauseAtStart || player.muted || signal.aborted) {
      throw first.refusal ?? notStartedError()
    }
    player.muted = true
    const second = await askToPlay()
    if (second.started) return { muted: true }
    player.muted = false
    throw first.refusal ?? second.refusal ?? notStartedError()
  }
  player.pause = () => { state.paused = true; notePause(); call('pause').catch(() => {}) }
  player.load = () => { call('load').catch(() => {}) }
  Object.defineProperty(player, 'ready', { value: ready, enumerable: false })
  player.destroy = () => controller.abort()

  return player as unknown as MediaPlayerHandle
}

const isSleepTimer = (value: unknown): value is SleepTimer | null =>
  value === null || value === 'episode' || Number.isFinite(value)

const withDeadline = async <T>(work: () => Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('the player did not answer')), HANDSHAKE_MS) }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const refuseBadOrigin = (origin: string | undefined) => {
  if (origin === undefined || origin === '*') return
  if (origin === 'null') throw new TypeError('an opaque origin ("null") cannot be spoken to; leave `origin` unset and the sender check stands alone')
  // a url rather than an origin connects outbound (postMessage takes the origin of it) and matches
  // nothing inbound, where `event.origin` is always serialized: a silent one-way channel
  let parsed: URL
  try { parsed = new URL(origin) } catch { throw new TypeError(`\`origin\` must be an origin like https://example.com, not ${origin}`) }
  if (parsed.origin !== origin) throw new TypeError(`\`origin\` must be an origin like ${parsed.origin}, not ${origin}`)
}

// A window FIRST, by the duck test that survives a cross-origin window: `self === window` is one of
// the few reads such a window allows, and probing an iframe's `contentWindow` on it throws
// SecurityError. Then an iframe by shape rather than by instanceof, so an element from another realm
// is still one.
const isWindow = (value: unknown): value is Window => {
  try { return !!value && typeof value === 'object' && (value as Window).window === value } catch { return false }
}
const isFrame = (value: unknown): value is HTMLIFrameElement => {
  if (isWindow(value)) return false
  try { return !!value && typeof value === 'object' && 'contentWindow' in value } catch { return false }
}

const transportTo = (target: HTMLIFrameElement | Window | Transport, origin?: string): Transport => {
  if (isWindow(target)) {
    const pin = originPin(origin)
    return { emit: (message, transferables) => { target.postMessage(message, pin.target(), transferables ?? []) }, receive: fromWindowOnly(() => target, origin, pin) }
  }
  if (isFrame(target)) {
    if (!target.contentWindow) throw new TypeError('mediaPlayer: the iframe has no window yet; append it to a document first')
    const win = () => target.contentWindow
    const pin = originPin(origin)
    return {
      // read per message, not once: a frame that navigates keeps its element and swaps its window
      emit: (message, transferables) => { win()?.postMessage(message, pin.target(), transferables ?? []) },
      receive: fromWindowOnly(win, origin, pin),
    }
  }
  return target
}

/**
 * The origin this side speaks to and listens for, which is not known in advance when the caller did
 * not name one. Both halves use it, and only the EMBEDDER's half narrows: a player that declares no
 * origin keeps answering its framing window whatever that window is, deliberately, since that is
 * what lets an embedder on an opaque origin reach it at all.
 *
 * Until somebody answers, outbound has to be `'*'`: osra's announce is what starts the connection,
 * and a targetOrigin nobody matches means no connection at all. The FIRST admitted message pins its
 * origin, and everything after is both filtered on it and posted to it, so the window `'*'` is open
 * for is one message long.
 */
const originPin = (declared?: string) => {
  let pinned = declared && declared !== '*' ? declared : undefined
  return {
    // `postMessage` REFUSES "null" as a targetOrigin, so an opaque peer is pinned for what is
    // admitted and still spoken to with `'*'`: the alternative is a player in a sandboxed frame that
    // can never be reached at all. The sender check is what stands there.
    target: () => pinned && pinned !== 'null' ? pinned : '*',
    admits: (origin: string) => {
      if (pinned) return origin === pinned
      // "null" is every opaque origin at once (a sandboxed frame, a data: url). It is pinned all the
      // same: pinning it at least refuses a later navigation to a real origin in the same frame,
      // where leaving it unset would admit anything that frame became.
      if (origin) pinned = origin
      return true
    },
  }
}

/**
 * Hear one window. osra's own window receive hears every message the window gets; this hears the
 * sender it was given (the framing window for a player, the frame for an embedder) and the origin
 * pinned above. This is the whole inbound check: osra applies `origin` outbound as the postMessage
 * target, and inbound only on a bare Window transport, which this is not.
 */
const fromWindowOnly = (sender: () => Window | null, origin?: string, pin = originPin(origin)): ReceiveHandler => listener => {
  const onMessage = (event: MessageEvent) => {
    if (event.source !== sender()) return
    if (!pin.admits(event.origin)) return
    listener(event.data as Message, { source: event.source, origin: event.origin, receiveTransport: window })
  }
  window.addEventListener('message', onMessage)
  return () => window.removeEventListener('message', onMessage)
}
