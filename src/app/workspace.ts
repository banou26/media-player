import type { Bookmark } from '@banou/media-player'
import type { Collection } from './storage'
import type { Reconnect } from './use-playback'
import type { Folder, Library, Page, Playlist } from './library'

import { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useBack } from '../lib/react/hooks/use-back'
import { adopt, append, emptyLibrary, enqueue, move, playNext, removeMedia, toggle } from './library'
import { useSongs } from './music'
import { forgetAccess } from './storage'
import { useImports } from './use-imports'
import { usePlayback } from './use-playback'

type Dialog =
  | { type: 'link' | 'create' | 'settings' | 'help' | 'privacy' | 'licences' }
  | { type: 'add', ids: string[] }
  | { type: 'rename' | 'pick', playlist: Playlist }
  | { type: 'reconnect', request: Reconnect }
  | { type: 'confirm', title: string, action: string, accept: () => void }

/** The player over the whole app, beside the library, or reduced to a corner of it. */
export type View = 'library' | 'theater' | 'beside'

/** What one browser history entry shows. */
type Place = {
  page: Page
  view: View
  index: number
  /** Whether an earlier entry shows another page, for the Back button in the toolbar. */
  back: boolean
  /** The page the player was opened over. */
  over?: Page
  /** How far the page was scrolled when it was left. */
  top?: number
}

const same = (a: Page, b: Page) => JSON.stringify(a) === JSON.stringify(b)
const leave = (place: Place): Place => ({
  ...place, view: 'library', over: undefined, back: place.back || !!place.over && !same(place.page, place.over),
})

/** Pages and the opened player are browser history entries, so Back, Forward and reload work as on any site. */
const useNavigation = () => {
  const [place, setPlace] = useState<Place>(() =>
    leave(window.history.state?.player ?? { page: 'home', view: 'library', index: 0, back: false }))
  const [last, setLast] = useState(place.index)
  const [search, setSearch] = useState('')
  const [selection, setSelection] = useState<string[]>([])
  const [sidebar, setSidebar] = useState(false)
  const here = useRef(place)
  /** Closes what covers the page, and says whether anything did. */
  const uncover = useRef((): boolean => false)
  const settle = (next: Place) => {
    here.current = next
    setPlace(next)
  }
  const replace = (next: Place) => {
    window.history.replaceState({ player: next }, '')
    settle(next)
  }
  const push = (next: Omit<Place, 'index'>) => {
    const index = here.current.index + 1
    replace({ ...here.current, top: document.querySelector('.browser')?.scrollTop })
    window.history.pushState({ player: { ...next, index } }, '')
    settle({ ...next, index })
    setLast(index)
  }
  const reset = () => {
    setSearch('')
    setSidebar(false)
    setSelection([])
  }
  /** What is selected is part of what is shown, which another search changes. */
  const find = (text: string) => {
    if (text === search) return
    setSearch(text)
    setSelection([])
  }

  useEffect(() => {
    replace(here.current)
    const arrive = ({ state }: PopStateEvent) => {
      const from = here.current
      const next: Place | undefined = state?.player
      if (!next || next.index === from.index) return
      // on a phone Back closes what lies over the page, and leaves the page
      if (next.index < from.index && uncover.current()) return window.history.go(from.index - next.index)
      settle(next)
      if (!same(next.page, from.page)) return reset()
      // Closing the player leaves a second entry for the same page. Pass over it.
      if (next.view === 'library' && from.view === 'library') window.history.go(next.index < from.index ? -1 : 1)
    }
    window.addEventListener('popstate', arrive)
    return () => window.removeEventListener('popstate', arrive)
  }, [])

  const go = (page: Page) => {
    reset()
    const { current } = here
    if (current.view === 'beside') replace({ ...current, page, top: 0 })
    else if (current.view === 'theater' || !same(page, current.page)) push({ page, view: 'library', back: true })
  }
  const setView = (view: View) => {
    const { current } = here
    if (view === current.view) return
    if (view === 'library') replace(leave(current))
    else if (current.view === 'library') push({ ...current, view, over: current.page })
    else replace({ ...current, view })
  }
  return {
    page: place.page, top: place.top ?? 0, view: place.view, setView,
    canBack: place.back, canForward: place.index < last, travel: (step: 1 | -1) => window.history.go(step),
    search, find, selection, setSelection, sidebar, setSidebar, go, uncover,
    /** After removing what a page showed. Earlier entries may name it too, and those open Home. */
    clearTrail: () => {
      reset()
      const { index } = here.current
      replace({ page: 'home', view: 'library', index, back: false })
      setLast(index)
    },
  }
}

/** The app owns navigation, order and storage. Playback stays mounted while the library changes. */
export const useWorkspace = (store: Collection) => {
  const [library, update] = useState(store.data)
  const [savingPlaylist, setSavingPlaylist] = useState(false)
  const clearVersion = useRef(0)
  const [history, setHistory] = useState(store.history)
  const [dialog, show] = useState<Dialog>()
  const [message, setMessage] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const notify = useCallback((value: string) => {
    clearTimeout(timer.current)
    setMessage(value)
    timer.current = setTimeout(() => setMessage(''), 3800)
  }, [])
  useEffect(() => () => clearTimeout(timer.current), [])
  const saveError = useCallback(() => notify('Storage unavailable. Changes may be lost on reload.'), [notify])
  useEffect(() => {
    // A whole-library write during a playlist save would replace the new name with the old one.
    if (!savingPlaylist && store.data !== library) void store.save(library).catch(saveError)
  }, [store, library, savingPlaylist, saveError])
  useEffect(() => {
    if (store.history !== history) void store.remember(history).catch(saveError)
  }, [store, history, saveError])
  const latest = useRef(library)
  latest.current = library
  useEffect(() => store.follow(change => {
    if (change.library) update(store.data = adopt(latest.current, change.library))
    if (change.history) setHistory(store.history = change.history)
  }), [store])

  const items = useMemo(() => new Map(library.media.map(item => [item.id, item])), [library.media])
  const patch = (values: Partial<Library>) => update(lib => ({ ...lib, ...values }))
  const setQueue = (queue: string[]) => patch({ queue })
  const navigation = useNavigation()
  const { page: visited, setSelection, go } = navigation
  const playlist = typeof visited === 'object' && 'playlist' in visited
    ? library.playlists.find(list => list.id === visited.playlist) : undefined
  const folder = typeof visited === 'object' && 'folder' in visited
    ? library.folders.find(dir => dir.id === visited.folder) : undefined
  const directory = typeof visited === 'object' && 'directory' in visited ? visited.directory : ''
  const page = typeof visited === 'object' && !playlist && !folder ? 'home' : visited
  const playback = usePlayback({
    library, items, access: store.access, history, setHistory, setQueue, notify,
    view: navigation.view, setView: navigation.setView,
    reconnect: request => show({ type: 'reconnect', request }),
    // not in the place of what is open
    ask: item => show(open => open ?? { type: 'confirm', title: 'Play “' + item.name + '”?', action: 'Play', accept: () => void now.current.play(item) }),
    openList: link => {
      // the playlist takes its place, unless another one has it as an entry
      if (!library.playlists.some(({ ids }) => ids.includes(link.id))) update(lib => removeMedia(lib, new Set([link.id])))
      void imports.importList(link.url!)
    },
  })
  const { playing } = playback
  /** Something else can play by the time that a file has been chosen, or a question answered. */
  const now = useRef(playback)
  now.current = playback
  const songs = useSongs(
    library.media, store.access, page === 'music' || !!navigation.search,
    playing && store.access.get(playing.item.folder ?? playing.item.id),
  )
  navigation.uncover.current = () => {
    const queue = document.querySelector('.queue')
    if (queue && getComputedStyle(queue).position === 'absolute') playback.setShowQueue(false)
    else if (navigation.sidebar) navigation.setSidebar(false)
    else return false
    return true
  }
  const seen = navigation.view !== 'theater'
  const open = playback.showQueue ? 'queue'
    : seen && (navigation.sidebar ? 'navigation' : navigation.selection.length ? 'selection' : navigation.search && 'search')
  useBack(open, () => {
    if (open === 'queue') playback.setShowQueue(false)
    else if (open === 'navigation') navigation.setSidebar(false)
    else if (open === 'selection') setSelection([])
    else navigation.find('')
  })
  const changeList = (id: string, fn: (list: Playlist) => Playlist) => {
    update(lib => ({ ...lib, playlists: lib.playlists.map(list => list.id === id ? fn(list) : list) }))
  }
  const add = (ids: string[], destination: 'queue' | 'next' | { playlist: string }) => {
    if (destination === 'queue' || destination === 'next') {
      const place = destination === 'next' ? playNext : enqueue
      const { current } = now.current
      update(lib => ({ ...lib, queue: place(lib.queue, current, ids) }))
      notify(destination === 'next' ? 'Playing next' : 'Added to queue')
    } else {
      changeList(destination.playlist, list => ({ ...list, ids: append(list.ids, ids) }))
      notify('Added to playlist')
    }
    setSelection([])
  }
  const imports = useImports({
    access: store.access, library, update, go, notify, playback, add,
  })

  const savePlaylist = async (name: string, ids: string[], existing?: Playlist) => {
    const version = clearVersion.current
    const id = existing?.id ?? crypto.randomUUID()
    const change = (lib: Library): Library => ({
      ...lib,
      playlists: existing
        ? lib.playlists.map(list => list.id === id ? { ...list, name } : list)
        : [...lib.playlists, { name, id, ids: [...new Set(ids)] }],
    })
    // A reload can interrupt a write even after its bytes have been handed to the browser.
    // Publish the new name after close, and keep edits made while it was saving.
    const next = change(library)
    setSavingPlaylist(true)
    await store.save(next).catch(saveError)
    setSavingPlaylist(false)
    if (clearVersion.current !== version) return id
    if (latest.current === library) store.data = next
    update(current => current === library ? next : change(current))
    return id
  }
  const removeList = (list: Playlist) => show({
    type: 'confirm', title: 'Delete “' + list.name + '”?', action: 'Delete playlist',
    accept: () => {
      update(lib => ({ ...lib, playlists: lib.playlists.filter(p => p.id !== list.id) }))
      navigation.clearTrail()
    },
  })

  const forget = (ids: string[], root?: Folder) => show({
    type: 'confirm', title: 'Remove ' + (root ? '“' + root.name + '”' : ids.length === 1 ? 'this item' : 'these items')
      + ' from your library and playlists?', action: 'Remove',
    accept: () => {
      const removed = new Set(ids)
      const { current, pending, close } = now.current
      // what is being opened takes the place of what plays
      const on = pending?.id ?? current
      if (on && removed.has(on)) close()
      update(lib => {
        const next = removeMedia(lib, removed)
        return root ? { ...next, folders: next.folders.filter(f => f.id !== root.id) } : next
      })
      setHistory(records => Object.fromEntries(Object.entries(records).filter(([id]) => !removed.has(id))))
      void forgetAccess(store.access, root ? [root.id] : ids).catch(saveError)
      setSelection([])
      if (root) navigation.clearTrail()
    },
  })

  const clearHistory = () => show({
    type: 'confirm', title: 'Clear recent plays and saved positions?', action: 'Clear history',
    accept: () => setHistory({}),
  })
  const clearLibrary = () => show({
    type: 'confirm', title: 'Clear playlists, file references and history on this device?', action: 'Clear library',
    accept: () => {
      clearVersion.current++
      imports.stop()
      playback.close()
      playback.setRepeat('off')
      navigation.clearTrail()
      update(({ grid, sort, keepHistory }) => ({ ...emptyLibrary(), grid, sort, keepHistory }))
      setHistory({})
      void forgetAccess(store.access, [...store.access.keys()]).catch(saveError)
    },
  })
  const favorite = (id: string) => patch({ favorites: toggle(library.favorites, id) })
  const bookmark = (id: string, bookmarks: Bookmark[]) => {
    update(lib => ({ ...lib, media: lib.media.map(item => item.id === id ? { ...item, bookmarks } : item) }))
  }
  const watched = (id: string) => setHistory(records => {
    const next = { ...records }
    if (next[id]?.finished) delete next[id]
    else next[id] = { time: 0, duration: records[id]?.duration ?? 0, played: Date.now(), finished: true }
    return next
  })

  const reorder = (source: 'queue' | Playlist, from: number, to: number) => {
    if (source === 'queue') setQueue(move(library.queue, from, to))
    else changeList(source.id, list => ({ ...list, ids: move(list.ids, from, to) }))
  }

  return {
    library, history, items, access: store.access, songs, message, notify, dialog, show, patch, playlist, folder, directory,
    ...navigation, page,
    playback, imports, setQueue, add, changeList, savePlaylist, savingPlaylist, removeList, forget, clearHistory, clearLibrary,
    favorite, bookmark, watched, reorder,
  }
}

export const Workspace = createContext<ReturnType<typeof useWorkspace> | null>(null)
/**
 * What the library reads, so that it can stay as it is. A second provider of the same context does not do it: React 19
 * still calls all that reads it below when the one above changes (measured 2026-12-23).
 */
export const Shown = createContext<ReturnType<typeof useWorkspace> | null>(null)
export const useApp = () => use(Shown) ?? use(Workspace)!
