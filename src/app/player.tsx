import type { ReactNode } from 'react'
import type { Bookmark, MediaPlayerOptions, MediaPlayerRemoteOptions } from '@banou/media-player'
import type { Playing } from './use-playback'
import type { Media } from './library'
import type { Song } from './music'
import type { Trouble } from './native-source'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { exitFullscreen, fullscreenElement, fullscreenEnabled, requestFullscreen } from '@banou/ponyfill/fullscreen'
import MediaPlayer, { allowAutoplay, usePlayer } from '@banou/media-player'
import { ArrowLeft, Disc3, Expand, ListVideo, PanelLeft, Pause, Play, SkipForward, X } from 'lucide-react'

import { usePlayerCadence } from '../cadence'
import { playerAssets } from '../asset-urls'
import { settings, useSettings } from '../settings'
import { Button } from './controls'
import { fileTitle, isWatched } from './library'
import { readTags } from './music'
import { playNative } from './native-source'
import { isOver, seekBudget } from './use-playback'
import { useApp } from './workspace'

const mediaSession = navigator.mediaSession as MediaSession | undefined

for (const press of ['click', 'keydown']) {
  addEventListener(press, () => {
    allowAutoplay('audio')
    allowAutoplay('video')
  }, true)
}

/** The tab title, the system's media controls and the media keys follow what is playing. */
const useNowPlaying = (item: Media) => {
  const { playback } = useApp()
  const { previous, next } = playback
  const latest = useRef(playback)
  latest.current = playback
  useEffect(() => {
    const title = fileTitle(item.name)
    document.title = title + ' - FKN Player'
    if (mediaSession) mediaSession.metadata = new MediaMetadata({ title })
    return () => {
      document.title = 'FKN Player'
      if (mediaSession) mediaSession.metadata = null
    }
  }, [item])
  useEffect(() => {
    // the first one again: without this, iOS 26.5 leaves Next out as well
    const back = previous ?? (next && item.id)
    mediaSession?.setActionHandler('previoustrack', back ? () => latest.current.select(back) : null)
    mediaSession?.setActionHandler('nexttrack', next ? () => latest.current.select(next) : null)
    return () => {
      mediaSession?.setActionHandler('previoustrack', null)
      mediaSession?.setActionHandler('nexttrack', null)
    }
  }, [previous, next, item.id])
}

const PlaybackEvents = ({ playing, onAway }: { playing: Playing, onAway: (away: boolean) => void }) => {
  const { playback, history } = useApp()
  const player = usePlayer()
  const away = usePlayer(state => state.inPictureInPictureWindow)
  // Before the window is painted: each film starts out in the page, and brings this page's buttons along.
  useLayoutEffect(() => onAway(away), [away])
  const ready = usePlayer(state => playing.source ? state.ready : state.duration > 0)
  const latest = useRef(playback)
  latest.current = playback
  const resumed = useRef(false)
  const played = useRef(false)
  /** The seconds that a watched film has yet to play until it counts as being watched again. */
  const grace = useRef(60)
  if (!history[playing.item.id]?.finished) grace.current = 0
  // A failed read is tried again while what is loaded plays. After that a file is lost, but the server of a link can come back,
  // unless the film itself is at fault. Safari does not tell that it is waiting on its way to a place that is not loaded.
  const waits = usePlayer(({ waiting, seeking, paused, buffered, currentTime }) =>
    waiting || (seeking && !paused && !buffered.some(([start, end]) => start <= currentTime && currentTime < end)))
  const over = usePlayer(({ playbackError, ready }) =>
    !!playbackError && (!ready || (waits && (!playing.item.url || (playbackError as Error).message === 'Playback failed'))))
  useEffect(() => { if (over) void playback.giveUp(player.state.playbackError) }, [over])
  // A sound file without any sound has no length, so it is never `ready` (Chromium 151).
  const empty = usePlayer(({ ended, duration }) => ended && !duration)
  useEffect(() => { if (empty) playback.ended(false) }, [empty])

  useEffect(() => {
    const media = player.target?.media as HTMLMediaElement | undefined
    if (!media || !ready) return
    let savedAt = -1
    let last = media.currentTime
    let completed = false
    const resume = () => {
      if (resumed.current || !media.duration) return
      resumed.current = true
      if (playing.start <= 0 || playing.start >= media.duration - 1) return
      if (player.state.requestSeek) player.state.requestSeek(playing.start)
      else media.currentTime = playing.start
    }
    const record = () => {
      const { duration, currentTime: time } = media
      if (!Number.isFinite(duration) || duration <= 0 || (!time && !media.ended) || media.seeking) return
      const finished = media.ended || isWatched(playing.item, time, duration)
      if (grace.current > 0 && !finished) return
      savedAt = time
      latest.current.remember({ duration, time, played: Date.now(), finished })
    }
    const tick = () => {
      // after a failure the time is told once more, still at 0 (Chromium 151)
      if (media.ended || !media.currentTime) return
      played.current = true
      completed = false
      const step = media.currentTime - last
      last = media.currentTime
      // a longer one is a jump, at every speed
      if (step > 0 && step < 5) grace.current -= step
      if (savedAt < 0 || Math.abs(media.currentTime - savedAt) >= 5) record()
    }
    const end = () => {
      if (completed) return
      completed = true
      record()
      // The time is told four times a second, and a short sound ends before that, one of 0.8 s at the highest speed (Chromium 151).
      latest.current.ended(played.current || (media.duration > 0 && media.duration < 2), () => void media.play().catch(() => {}))
    }
    // Played again from its start. `tick` would be too late: `seeked` can come first, and saves the place (Chromium 158).
    const restart = () => { if (completed && media.currentTime < 5) grace.current = 60 }
    resume()
    media.addEventListener('loadedmetadata', resume)
    media.addEventListener('timeupdate', tick)
    media.addEventListener('seeking', restart)
    media.addEventListener('seeked', record)
    media.addEventListener('pause', record)
    media.addEventListener('ended', end)
    window.addEventListener('pagehide', record)
    return () => {
      media.removeEventListener('loadedmetadata', resume)
      media.removeEventListener('timeupdate', tick)
      media.removeEventListener('seeking', restart)
      media.removeEventListener('seeked', record)
      media.removeEventListener('pause', record)
      media.removeEventListener('ended', end)
      window.removeEventListener('pagehide', record)
      if (!completed) record()
    }
  }, [player, ready, playing.start])
  return null
}

const PlayerHeader = ({ item, leave }: { item: Playing['item'], leave: () => void }) => {
  const { playback, library, go, playlist } = useApp()
  const folder = library.folders.find(root => root.id === item.folder)
  return (
    <div className="player-head">
      <Button icon={ArrowLeft} label="Back to library" onClick={leave} />
      <Button icon={PanelLeft} className="library-return" label={playback.beside ? 'Hide library' : 'Browse library'}
        aria-pressed={playback.beside} onClick={() => {
          // Open the pane first. Pages visited in it then replace each other instead of piling up behind Back.
          playback.setBeside(!playback.beside)
          if (!playback.beside && folder && !playlist) go({ folder: folder.id, directory: item.directory ?? '' })
        }}>
        <span dir="auto">{playlist?.name ?? folder?.name ?? 'Library'}</span>
      </Button>
      <strong role="heading" aria-level={1} dir="auto">{item.name}</strong>
      <Button icon={ListVideo} label={playback.showQueue ? 'Hide queue' : 'Show queue'} aria-pressed={playback.showQueue}
        onClick={() => playback.setShowQueue(!playback.showQueue)} />
      <Button icon={X} label="Close player" onClick={playback.close} />
    </div>
  )
}

const Mini = ({ item }: { item: Playing['item'] }) => {
  const { playback } = useApp()
  const player = usePlayer()
  const paused = usePlayer(state => state.paused)
  const time = usePlayer(state => state.currentTime)
  const duration = usePlayer(state => state.duration)
  const expand = () => playback.setExpanded(true)
  return (
    <div className="mini" onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      <button type="button" className="mini-expand" aria-label="Expand player" onClick={expand}><Expand size={18} /></button>
      <div className="mini-row">
        <Button icon={paused ? Play : Pause} label={paused ? 'Play' : 'Pause'}
          onClick={() => paused ? void player.play().catch(() => {}) : player.pause()} />
        <button type="button" onClick={expand} className="mini-title" dir="auto">{fileTitle(item.name)}</button>
        {playback.next && <Button icon={SkipForward} label="Next" onClick={() => playback.select(playback.next!)} />}
        <Button className="mini-queue" icon={ListVideo} label="Toggle queue" onClick={() => playback.setShowQueue(!playback.showQueue)} />
        <Button icon={X} label="Close player" onClick={playback.close} />
      </div>
      {duration > 0 && <span className="progress" style={{ width: Math.min(100, time / duration * 100) + '%' }} />}
    </div>
  )
}

const AudioCover = ({ source, title }: { source: File | string, title: string }) => {
  const [details, setDetails] = useState<{ song: Song, picture?: string }>()
  useEffect(() => {
    if (typeof source === 'string') return
    let active = true
    let picture: string | undefined
    void readTags(source, true).then(({ song, cover }) => {
      if (!active) return
      if (cover) picture = URL.createObjectURL(cover)
      setDetails({ song, picture })
      if (mediaSession) mediaSession.metadata = new MediaMetadata({
        title: song.title ?? fileTitle(title), artist: song.artist, album: song.album, artwork: picture ? [{ src: picture }] : [],
      })
    }).catch(() => {})
    return () => {
      active = false
      if (picture) URL.revokeObjectURL(picture)
    }
  }, [source, title])
  return (
    <div className="audio-cover">
      {details?.picture ? <img src={details.picture} alt="" /> : <Disc3 strokeWidth={0.8} />}
      <strong dir="auto">{details?.song.title ?? fileTitle(title)}</strong>
      {details?.song.artist && <span dir="auto">{details.song.artist}</span>}
    </div>
  )
}

const Failed = () => {
  const setHideUI = usePlayer(state => state.setHideUI)
  // a film can have hidden the controls by the time it fails, and they lead to another one
  useEffect(() => setHideUI(false), [])
  return <div className="audio-cover" role="alert">Could not play this source. Try another file or link.</div>
}

const NativePlayer = ({ playing, options, children }: {
  playing: Playing, options: Omit<MediaPlayerRemoteOptions, 'media'>, children: ReactNode
}) => {
  const { item, input, stream } = playing
  const { playback } = useApp()
  const [element, setElement] = useState<HTMLMediaElement | null>(null)
  const place = useRef<HTMLElement>(null)
  // put in its place by hand, since it goes on from one item to the next
  useLayoutEffect(() => {
    const media = allowAutoplay(item.audio ? 'audio' : 'video')
    // the browser's own menu may have set them for the item before
    media.loop = media.controls = false
    place.current!.after(media)
    setElement(media)
    return () => media.remove()
  }, [])
  const [trouble, setTrouble] = useState<Trouble>()
  useEffect(() => { if (trouble === 'failed') void playback.giveUp() }, [trouble])
  useEffect(() => {
    if (element) return playNative(element, input, { stream, play: !isOver(options.sleepTimer), report: setTrouble })
  }, [element, input])
  // a film can have only sound, and Chromium and Firefox take a picture that they cannot decode for none, without a word
  const [unseen, setUnseen] = useState(item.audio)
  useEffect(() => {
    if (!(element instanceof HTMLVideoElement)) return
    // of a stream Safari has the metadata before the size (26.5)
    const look = () => setUnseen(element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !element.videoWidth)
    const types = ['loadeddata', 'resize']
    for (const type of types) element.addEventListener(type, look)
    return () => { for (const type of types) element.removeEventListener(type, look) }
  }, [element])
  return (
    <MediaPlayer {...options} media={element} externalSubtitles={playing.subtitles} externalSubtitleSelection={playing.selected}>
      <i hidden ref={place} />
      {trouble === 'failed' ? <Failed /> : unseen && <AudioCover source={input} title={item.name} />}
      {trouble === 'lost' && <div className="lost" role="alert">No connection. Trying again.</div>}
      {children}
    </MediaPlayer>
  )
}

export const PlayerView = ({ playing, fullscreen, leave }: {
  playing: Playing, fullscreen?: MediaPlayerOptions['fullscreen'], leave: () => void
}) => {
  const { playback, imports, dialog, items, bookmark } = useApp()
  const chosen = useSettings()
  const cadence = usePlayerCadence()
  const { source, item } = playing
  const { expanded, previous, next } = playback
  /** In a window of its own, which keeps the whole player whatever this page shows. */
  const [away, setAway] = useState(false)
  useNowPlaying(item)
  const header = expanded && <PlayerHeader item={item} leave={leave} />
  const options = {
    controls: expanded || away,
    shortcuts: expanded && !playback.beside && !playback.showQueue && !dialog ? 'window' : 'player',
    fullscreen,
    overlay: !away && header,
    episodeNavigation: {
      previous: previous ? { title: 'Previous', request: () => playback.select(previous) } : undefined,
      next: next ? { title: 'Next', request: () => playback.select(next) } : undefined,
    },
    autoplayNext: true, ambientMode: true,
    settings: chosen, onSettingsChange: settings.change,
    // from the library, since what is playing is the item as it was when it was opened
    bookmarks: items.get(item.id)?.bookmarks,
    onBookmarksChange: (bookmarks: Bookmark[]) => bookmark(item.id, bookmarks),
    browseSubtitles: item.audio ? undefined : { title: 'Open subtitles', request: () => void imports.chooseSubtitles() },
    sleepTimer: playback.sleepTimer, onSleepTimerChange: playback.setSleepTimer,
  } as const

  const observer = <>
    <PlaybackEvents playing={playing} onAway={setAway} />
    {!expanded && !away && <Mini item={item} />}
  </>
  if (!source) return <NativePlayer playing={playing} options={options}>{observer}</NativePlayer>

  return (
    <>
      <MediaPlayer {...playerAssets} {...options} publicPath={source.publicPath}
        read={source.read} size={source.length} readsDownload={source.readsDownload}
        externalSubtitles={playing.subtitles} externalSubtitleSelection={playing.selected}
        seekPrepareBudgetMs={seekBudget} videoLayer={cadence} autoplay>
        {observer}
      </MediaPlayer>
      {away && header}
    </>
  )
}

/** Fullscreen belongs to the app shell so it survives queue transitions. */
export const useTheater = () => {
  const ref = useRef<HTMLDivElement>(null)
  const { playback, notify } = useApp()
  const [active, setActive] = useState(false)
  const rate = useRef(1)
  // The speed holds for this visit, from one item to the next.
  const session = {
    onLoadStartCapture: ({ target }: React.SyntheticEvent) => {
      if (!(target instanceof HTMLMediaElement)) return
      target.defaultPlaybackRate = rate.current
      target.playbackRate = rate.current
    },
    onRateChangeCapture: ({ target }: React.SyntheticEvent) => {
      // the default is what an element comes back to between two items
      if (target instanceof HTMLMediaElement) rate.current = target.defaultPlaybackRate = target.playbackRate
    },
  }
  useEffect(() => {
    const sync = () => setActive(!!ref.current && fullscreenElement(document) === ref.current)
    document.addEventListener('fullscreenchange', sync)
    document.addEventListener('webkitfullscreenchange', sync)
    return () => {
      document.removeEventListener('fullscreenchange', sync)
      document.removeEventListener('webkitfullscreenchange', sync)
    }
  }, [])
  useEffect(() => {
    if (!playback.expanded && active) void exitFullscreen(document).catch(() => {})
  }, [active, playback.expanded])
  const request = () => {
    if (!ref.current) return
    const result = active ? exitFullscreen(document) : requestFullscreen(ref.current)
    void result.catch(() => notify('Fullscreen unavailable.'))
  }
  const leave = () => playback.setExpanded(false)
  return { ref, session, leave, fullscreen: fullscreenEnabled(document) ? { active, request } : undefined }
}
