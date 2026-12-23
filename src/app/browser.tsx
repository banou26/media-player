import type { Media, Playlist } from './library'
import type { Category } from './music'

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown, ArrowUp, Check, ChevronRight, CircleCheck, Download, FilePlus2, Folder, FolderOpen, FolderPlus, GripVertical,
  Heart, Link2, ListEnd, ListMusic, ListPlus, ListStart, ListVideo, Pencil, Play, RefreshCw, RotateCcw,
  SearchX, Shuffle, Square, Trash2, X,
} from 'lucide-react'

import { Artwork } from './artwork'
import { allowMedia, Button, draggedIds, mediaType, Menu, moveFocus } from './controls'
import { refocus } from './focus'
import {
  extension, fileTitle, ordered, removable, resumable, searchable, selectThrough, shuffled, siblings, timeLabel, toggle, upNext,
} from './library'
import illustration from './media.svg'
import { inAlbumOrder, musicGroups } from './music'
import { Breadcrumbs, ViewOptions } from './navigation'
import { downloadPlaylist } from './playlists'
import { useApp } from './workspace'

const Welcome = () => {
  const { imports, show } = useApp()
  return (
    <div className="welcome">
      <img alt="" src={illustration} draggable={false} />
      <h2>Open your media</h2>
      <p>Drop videos, music or folders here</p>
      <div className="button-row">
        <Button className="primary" icon={FolderOpen} onClick={() => void imports.chooseFiles()}>Open files</Button>
        <Button className="secondary" icon={FolderPlus} onClick={() => void imports.chooseFolder()}>Add folder</Button>
      </div>
      <Button className="open-link" icon={Link2} onClick={() => show({ type: 'link' })}>Open link</Button>
    </div>
  )
}

const ItemActions = ({ item, index, list, queue }: { item: Media, index: number, list?: Playlist, queue: () => string[] }) => {
  const { library, add, favorite, watched, history, show, playback, forget, reorder, changeList } = useApp()
  const { id } = item
  const progress = history[id]
  return (
    <Menu label={'Actions for ' + item.name}>
      {resumable(item, progress) &&
        <Button icon={RotateCcw} onClick={() => void playback.play(item, queue(), false)}>Play from start</Button>}
      <Button icon={ListStart} onClick={() => add([id], 'next')}>Play next</Button>
      <Button icon={ListEnd} onClick={() => add([id], 'queue')}>Add to queue</Button>
      <Button icon={ListPlus} onClick={() => show({ type: 'add', ids: [id] })}>Add to playlist</Button>
      <Button icon={Heart} onClick={() => favorite(id)}>{library.favorites.includes(id) ? 'Remove from favorites' : 'Add to favorites'}</Button>
      {library.keepHistory && !item.temporary && <Button icon={CircleCheck} onClick={() => watched(id)}>
        {progress?.finished ? 'Mark as unwatched' : 'Mark as watched'}
      </Button>}
      {(list || removable(item)) && <hr />}
      {list ? (
        <>
          <Button icon={ArrowUp} disabled={!index} onClick={() => reorder(list, index, index - 1)}>Move up</Button>
          <Button icon={ArrowDown} disabled={index === list.ids.length - 1} onClick={() => reorder(list, index, index + 1)}>Move down</Button>
          <Button icon={X} onClick={() => changeList(list.id, source => ({ ...source, ids: source.ids.filter(key => key !== id) }))}>
            Remove from playlist
          </Button>
        </>
      ) : removable(item) && <Button icon={Trash2} className="danger" onClick={() => forget([id])}>Remove from library</Button>}
    </Menu>
  )
}

const MediaItem = ({ item, index, shown, queue, list, note }: {
  item: Media, index: number, shown: Media[], queue: () => string[], list?: Playlist, note?: string
}) => {
  const { library, history, playback, items, add, reorder, selection, setSelection, favorite, songs } = useApp()
  const grid = library.grid && !playback.beside
  const { name, id } = item
  const about = useId()
  const current = playback.current === id
  const selected = selection.includes(id)
  const progress = history[id]
  const folder = library.folders.find(dir => dir.id === item.folder)
  const tags = songs.get(item)
  const detail = [
    note,
    tags?.artist ?? (item.url ? new URL(item.url).host : folder ? folder.name + (item.directory ? ' / ' + item.directory.slice(0, -1) : '') : undefined),
    tags?.album,
    extension(name), item.subtitles?.length ? 'CC' : undefined,
  ].filter(Boolean).join(' · ')
  const liked = library.favorites.includes(id)
  const select = (event: React.MouseEvent) => setSelection(event.shiftKey
    ? selectThrough(shown.map(other => other.id), selection, id) : toggle(selection, id))
  return (
    <div className="media-item" role="listitem" data-id={id} data-selected={selected} data-current={current} draggable
      onDragStart={event => {
        event.dataTransfer.setData(mediaType, (selected ? selection : [id]).join('\n'))
        event.dataTransfer.effectAllowed = 'copyMove'
      }}
      onDragOver={list && allowMedia}
      onDrop={list && (event => {
        const ids = draggedIds(event.dataTransfer, items)
        if (ids.length === 1 && list.ids.includes(ids[0])) reorder(list, list.ids.indexOf(ids[0]), index)
        else if (ids.length) add(ids, { playlist: list.id })
      })}>
      {!grid && list && <GripVertical size={16} className="grip" />}
      <button type="button" className="media-link" title={name}
        aria-label={'Play ' + name} aria-describedby={['detail', 'time', 'art'].map(part => about + part).join(' ')} aria-current={current || undefined}
        onClick={event => {
          if (event.shiftKey || event.ctrlKey || event.metaKey || selection.length) select(event)
          else playback.open(item, queue())
        }}>
        <Artwork item={item} compact={!grid} id={about + 'art'} />
        <span className="title-block">
          <strong dir="auto">{tags?.title ?? fileTitle(name)}</strong>
          {detail && <small dir="auto" id={about + 'detail'}>{detail}</small>}
        </span>
        {!grid && !!progress?.duration && <span className="time" id={about + 'time'}>{timeLabel(progress.duration)}</span>}
      </button>
      <div className="item-actions">
        <Button icon={Heart} label={(liked ? 'Unfavorite ' : 'Favorite ') + name} className="like"
          aria-pressed={liked} onClick={() => favorite(id)} />
        <ItemActions item={item} index={index} list={list} queue={queue} />
      </div>
      <Button className="select-item" icon={selected ? Check : Square} label={'Select ' + name}
        aria-pressed={selected} onClick={select} />
    </div>
  )
}

/** A mixed shelf holds unrelated items, so each one queues the rest of its own folder and not its neighbors. */
const Shelf = ({ media, list, mixed = false, note }: {
  media: Media[], list?: Playlist, mixed?: boolean, note?: (item: Media) => string | undefined
}) => {
  const { library, selection, playback, page, search } = useApp()
  // of each list, so that it is as long as it was left when a person comes back to it
  const [counts, setCounts] = useState<Record<string, number>>({})
  const shown = JSON.stringify([page, search])
  const count = counts[shown] ?? 72
  const queue = (item: Media) => (mixed ? siblings(library.media, item) : media).map(other => other.id)
  return (
    <>
      <div className={library.grid && !playback.beside ? 'tiles' : 'rows'} role="list" data-selecting={selection.length > 0}>
        {media.slice(0, count).map((item, index) =>
          <MediaItem key={item.id} item={item} shown={media} queue={() => queue(item)} list={list} index={index} note={note?.(item)} />)}
      </div>
      {media.length > count && <Button className="secondary more" onClick={() => setCounts({ ...counts, [shown]: count + 72 })}>Show more</Button>}
    </>
  )
}

const HomeShelves = ({ all }: { all: Media[] }) => {
  const { library, history, go } = useApp()
  const resume = useMemo(() => upNext(all, history), [all, history])
  const recent = ordered(all, 'added', history)
  return (
    <>
      {!!resume.length && <section className="shelf">
        <button type="button" className="shelf-title" onClick={() => go('recent')}>Continue playing <ChevronRight size={17} /></button>
        <Shelf media={resume.slice(0, 4)} mixed note={item => history[item.id] ? undefined : 'Up next'} />
      </section>}
      {!!recent.length && <section className="shelf">
        <h2>Recently added</h2>
        <Shelf media={recent.slice(0, 8)} mixed />
      </section>}
      {!!library.playlists.length && <section className="shelf">
        <h2>Playlists</h2>
        <div className="collections">
          {library.playlists.map(list =>
            <button type="button" key={list.id} onClick={() => go({ playlist: list.id })}>
              <ListMusic size={21} /><span dir="auto">{list.name}</span><small>{list.ids.length}</small>
            </button>)}
        </div>
      </section>}
      {!!library.folders.length && <section className="shelf">
        <h2>Folders</h2>
        <div className="collections">
          {library.folders.map(root =>
            <button type="button" key={root.id} onClick={() => go({ folder: root.id, directory: '' })}>
              <Folder size={20} /><span dir="auto">{root.name}</span>
            </button>)}
        </div>
      </section>}
    </>
  )
}

const Selection = ({ all }: { all: Media[] }) => {
  const { selection, setSelection, items, add, show, playback, playlist: activeList, search, changeList, forget } = useApp()
  const playlist = search ? undefined : activeList
  const picked = new Set(selection)
  const chosen = all.filter(item => picked.has(item.id))
  const ids = chosen.map(item => item.id)
  // one that has left the page is no longer selected
  useLayoutEffect(() => { if (ids.length < selection.length) setSelection(ids) })
  return (
    <div className="selection">
      <Button label="Cancel selection" icon={X} onClick={() => setSelection([])} />
      <strong>{ids.length} selected</strong>
      <Button onClick={() => setSelection(all.map(item => item.id))}>Select all</Button>
      <Button label="Play selection" icon={Play} onClick={() => {
        void playback.play(items.get(ids[0])!, ids)
        setSelection([])
      }} />
      <Button label="Queue selection" icon={ListVideo} onClick={() => add(ids, 'queue')} />
      <Button label="Add selection to playlist" icon={ListPlus} onClick={() => show({ type: 'add', ids })} />
      {(playlist || chosen.every(removable)) &&
        <Button label={playlist ? 'Remove selection from playlist' : 'Remove selection from library'} icon={Trash2}
          onClick={() => {
            if (!playlist) return forget(ids)
            changeList(playlist.id, list => ({ ...list, ids: list.ids.filter(id => !ids.includes(id)) }))
            setSelection([])
          }} />}
    </div>
  )
}

const CollectionActions = ({ media }: { media: Media[] }) => {
  const { library, playback, imports, show, folder, playlist, removeList, forget, add, page, clearHistory, notify, search } = useApp()
  const ids = media.map(m => m.id)
  const all = folder ? library.media.filter(item => item.folder === folder.id).map(item => item.id) : []
  return (
    <div className="collection-actions">
      {!!media.length && <>
        <Button icon={Play} className="primary" onClick={() => void playback.play(media[0], ids)}>Play all</Button>
        <Button label="Shuffle and play" icon={Shuffle} disabled={media.length < 2} onClick={() => {
          const queue = shuffled(ids)
          void playback.play(media.find(item => item.id === queue[0])!, queue)
        }} />
        <Button label="Add all to queue" icon={ListEnd} onClick={() => add(ids, 'queue')} />
        {(!playlist || search) && <Button label="Save as playlist" icon={ListPlus} onClick={() => show({ type: 'add', ids })} />}
      </>}
      {!search && folder && <>
        <Button className="folder-refresh" icon={RefreshCw} label="Refresh folder" onClick={() => void imports.refresh(folder)} />
        <Menu label="Folder options">
          <Button className="menu-refresh" icon={RefreshCw} onClick={() => void imports.refresh(folder)}>Refresh folder</Button>
          <Button icon={FolderOpen} onClick={() => void imports.chooseFolder(folder)}>Reconnect folder</Button>
          <Button icon={Trash2} onClick={() => forget(all, folder)}>Remove folder</Button>
        </Menu>
      </>}
      {!search && playlist && <>
        <Button icon={ListMusic} label="Add from library" disabled={!library.media.length} onClick={() => show({ type: 'pick', playlist })} />
        <Menu label="Playlist options">
          <Button icon={FilePlus2} onClick={() => void imports.chooseFiles({ playlist: playlist.id })}>Add files to playlist</Button>
          <Button icon={Pencil} onClick={() => show({ type: 'rename', playlist })}>Rename playlist</Button>
          <Button icon={Download} disabled={!media.length} onClick={() => {
            if (!downloadPlaylist(playlist, media, library.folders)) notify('No reusable links or files to export.')
            else if (media.some(item => item.temporary)) notify('Temporary links were left out.')
          }}>Export M3U8</Button>
          <Button icon={Trash2} onClick={() => removeList(playlist)}>Delete playlist</Button>
        </Menu>
      </>}
      {!search && page === 'recent' && media.length > 0 && <Button icon={Trash2} label="Clear history" onClick={clearHistory} />}
    </div>
  )
}

const Empty = () => {
  const { search, page, playlist, folder, go, imports, show, library } = useApp()
  const Icon = search ? SearchX : playlist ? ListMusic : folder ? Folder : page === 'favorites' ? Heart : FilePlus2
  return (
    <div className="empty">
      <Icon size={34} strokeWidth={1.4} />
      <h2>{search ? 'No matching media' : playlist ? 'Playlist is empty' : folder ? 'No media in this folder'
        : page === 'favorites' ? 'No favorites yet' : page === 'recent' ? 'No recent plays'
        : page === 'links' ? 'No saved links' : page === 'music' ? 'No music yet' : 'No videos yet'}</h2>
      {!search && (page === 'links' ? <Button className="secondary" icon={Link2} onClick={() => show({ type: 'link' })}>Open link</Button>
        : playlist ? <div className="button-row">
          {!!library.media.length && <Button className="secondary" icon={ListMusic} onClick={() => show({ type: 'pick', playlist })}>Choose media</Button>}
          <Button className="secondary" icon={FilePlus2} onClick={() => void imports.chooseFiles({ playlist: playlist.id })}>Add files</Button>
        </div>
          : page === 'favorites' || page === 'recent' || folder ? <Button className="secondary" onClick={() => go('home')}>Go home</Button>
            : <Button className="secondary" icon={FilePlus2} onClick={() => void imports.chooseFiles('library')}>Add files</Button>)}
    </div>
  )
}

const MusicBrowser = ({ media }: { media: Media[] }) => {
  const { songs, setSelection, selection } = useApp()
  const [category, setCategory] = useState<Category>()
  const [group, setGroup] = useState<string>()
  const groups = useMemo(() => category ? musicGroups(media, songs, category) : [], [media, songs, category])
  const selected = groups.find(({ key }) => key === group)
  const visible = !selected ? media : category === 'album' ? inAlbumOrder(selected.tracks, songs) : selected.tracks
  return (
    <div className="music-browser">
      <div className="music-categories">
        {([['Tracks', undefined], ['Albums', 'album'], ['Artists', 'artist'], ['Genres', 'genre']] as const).map(([title, key]) =>
          <Button key={title} aria-pressed={key === category} onClick={() => {
            setCategory(key); setGroup(undefined); setSelection([])
          }}>{title}</Button>)}
      </div>
      {category && !selected ? (
        <div className="collections">
          {groups.map(({ key, name, credit, tracks }) =>
            <button key={key} type="button" onClick={() => setGroup(key)}>
              <Artwork item={tracks[0]} compact />
              <span className="title-block">
                <strong dir="auto">{name}</strong>
                {credit && <small dir="auto">{credit}</small>}
              </span>
              <small>{tracks.length}</small>
            </button>)}
        </div>
      ) : (
        <>
          {selected && <button type="button" className="shelf-title" onClick={() => { setGroup(undefined); setSelection([]) }}>
            {selected.name}<X size={16} />
          </button>}
          <CollectionActions media={visible} />
          <Shelf media={visible} />
          {!!selection.length && <Selection all={visible} />}
        </>
      )}
    </div>
  )
}

export const Browser = () => {
  const { page, top, library, folder, directory, history, items, playlist, selection, search, go, songs, playback } = useApp()
  const viewport = useRef<HTMLDivElement>(null)
  const { sort } = library
  useEffect(() => { viewport.current?.scrollTo(0, 0) }, [search])
  useEffect(() => { viewport.current?.scrollTo(0, top) }, [page])
  const { current, expanded, beside } = playback
  const covered = expanded && !beside
  const played = useRef(current)
  if (current) played.current = current
  /** At the card of the film, or on another page at the top. */
  const arrive = () => refocus(
    viewport.current!.querySelector(`[data-id="${CSS.escape(played.current!)}"] .media-link`) ?? viewport.current!.querySelector('h1'),
  )
  useLayoutEffect(() => { if (!covered && played.current && document.activeElement === document.body) arrive() }, [covered, !current])
  useLayoutEffect(() => {
    if (!beside) return
    const { activeElement: opener } = document
    arrive()
    return () => refocus(opener)
  }, [beside])
  const visited = useRef(page)
  useLayoutEffect(() => {
    if (visited.current !== page && document.activeElement === document.body) refocus(viewport.current!.querySelector('h1'))
    visited.current = page
  }, [page])
  const query = searchable(search.trim())
  const home = page === 'home' && !query
  const all = library.media
  const empty = home && !all.length && !library.folders.length && !library.playlists.length
  const media = useMemo(() => {
    if (!query && playlist) return playlist.ids.map(id => items.get(id)).filter(item => item !== undefined)
    const roots = new Map(library.folders.map(root => [root.id, root.name]))
    const found = all.filter(item => {
      if (query) {
        const tags = songs.get(item)
        return searchable([
          item.name, item.folder && roots.get(item.folder), item.directory, tags?.title, tags?.artist, tags?.album, tags?.genre,
        ].join(' ')).includes(query)
      }
      if (folder) return item.folder === folder.id && item.directory === directory && !item.missing
      if (page === 'recent') return !!history[item.id]
      if (page === 'favorites') return library.favorites.includes(item.id)
      if (item.missing) return false
      if (page === 'links') return !!item.url && !item.temporary
      if (page === 'music') return item.audio
      if (page === 'videos') return !item.audio
      return home
    })
    return ordered(found, !query && page === 'recent' ? 'recent' : sort, history)
  }, [all, query, folder, directory, playlist, items, home, page, sort, history, library.favorites, library.folders, songs])
  const music = page === 'music' && !query && media.length > 0
  const directories = !query && folder?.directories.filter(path => path.startsWith(directory)
    && path !== directory && !path.slice(directory.length, -1).includes('/'))

  return (
    <div className="browser" ref={viewport} onKeyDown={moveFocus}>
      <div className="page-title">
        <Breadcrumbs />
        {!empty && !!media.length && <ViewOptions sortable={!home && (!!query || (!playlist && page !== 'recent'))} />}
      </div>
      <div className="heard" role="status">{query && media.length + (media.length === 1 ? ' result' : ' results')}</div>
      {empty ? <Welcome /> : home ? <HomeShelves all={media} /> : music ? <MusicBrowser media={media} /> : (
        <>
          {(!query || media.length > 0) && <CollectionActions media={media} />}
          {folder && directories && directories.length > 0 && <div className="collections">
            {directories.map(path =>
              <button type="button" key={path} onClick={() => go({ folder: folder.id, directory: path })}>
                <Folder size={20} /><span dir="auto">{path.slice(directory.length, -1)}</span>
              </button>)}
          </div>}
          {media.length ? <Shelf media={media} list={query ? undefined : playlist} mixed={!query && page === 'recent'} />
            : !(directories && directories.length) && <Empty />}
        </>
      )}
      {!music && !!selection.length && <Selection all={media} />}
    </div>
  )
}
