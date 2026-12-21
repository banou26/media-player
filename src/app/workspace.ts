import type { Collection } from './storage'
import type { Reconnect } from './use-playback'
import type { Folder, Library, Page, Playlist, Sort } from './library'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { adopt, append, emptyLibrary, move, playNext, removeMedia, toggle } from './library'
import { useSongs } from './music'
import { forgetAccess } from './storage'
import { useImports } from './use-imports'
import { usePlayback } from './use-playback'

type Dialog =
  | { type: 'link' | 'create' | 'settings' | 'help' | 'privacy' }
  | { type: 'add', ids: string[] }
  | { type: 'rename' | 'pick', playlist: Playlist }
  | { type: 'reconnect', request: Reconnect }
  | { type: 'confirm', title: string, action: string, accept: () => void }

const useNavigation = () => {
  const [trail, setTrail] = useState<{ pages: Page[], index: number }>({ pages: ['home'], index: 0 })
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<Sort>('name')
  const [selection, setSelection] = useState<string[]>([])
  const [sidebar, setSidebar] = useState(false)
  const reset = () => {
    setSearch('')
    setSidebar(false)
    setSelection([])
  }
  const go = (page: Page) => {
    reset()
    setTrail(previous => {
      const { pages, index } = previous
      if (JSON.stringify(page) === JSON.stringify(pages[index])) return previous
      const next = [...pages.slice(0, index + 1), page].slice(-100)
      return { pages: next, index: next.length - 1 }
    })
  }
  const clearTrail = () => {
    reset()
    setTrail({ pages: ['home'], index: 0 })
  }
  const travel = (step: number) => {
    reset()
    setTrail(({ pages, index }) => ({ pages, index: Math.max(0, Math.min(index + step, pages.length - 1)) }))
  }
  return {
    page: trail.pages[trail.index], canBack: trail.index > 0, canForward: trail.index < trail.pages.length - 1,
    search, setSearch, sort, setSort, selection, setSelection, sidebar, setSidebar, go, travel, clearTrail,
  }
}

/** The app owns navigation, order and storage. Playback stays mounted while the library changes. */
export const useWorkspace = (store: Collection) => {
  const [library, update] = useState(store.data)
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
    if (store.data !== library) void store.save(library).catch(saveError)
  }, [store, library, saveError])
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
  const { page, setSelection, go } = navigation
  const songs = useSongs(library.media, store.access, page === 'music')
  const playlist = typeof page === 'object' && 'playlist' in page
    ? library.playlists.find(list => list.id === page.playlist) : undefined
  const folder = typeof page === 'object' && 'folder' in page
    ? library.folders.find(dir => dir.id === page.folder) : undefined
  const directory = typeof page === 'object' && 'directory' in page ? page.directory : ''

  const playback = usePlayback({
    library, items, access: store.access, history, setHistory, setQueue, notify,
    reconnect: request => show({ type: 'reconnect', request }),
  })
  const { current } = playback
  const changeList = (id: string, fn: (list: Playlist) => Playlist) => {
    update(lib => ({ ...lib, playlists: lib.playlists.map(list => list.id === id ? fn(list) : list) }))
  }
  const add = (ids: string[], destination: 'queue' | 'next' | { playlist: string }) => {
    if (destination === 'queue' || destination === 'next') {
      update(lib => ({
        ...lib,
        queue: destination === 'next' ? playNext(lib.queue, current, ids) : append(lib.queue, ids),
      }))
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

  const create = (name: string, ids: string[]) => {
    const list = { name, id: crypto.randomUUID(), ids: [...new Set(ids)] }
    update(lib => ({ ...lib, playlists: [...lib.playlists, list] }))
    go({ playlist: list.id })
    if (playback.expanded) playback.setExpanded(false)
  }
  const removeList = (list: Playlist) => show({
    type: 'confirm', title: 'Delete “' + list.name + '”?', action: 'Delete playlist',
    accept: () => {
      patch({ playlists: library.playlists.filter(p => p.id !== list.id) })
      navigation.clearTrail()
    },
  })

  const forget = (ids: string[], root?: Folder) => show({
    type: 'confirm', title: 'Remove ' + (root ? '“' + root.name + '”' : ids.length === 1 ? 'this item' : 'these items')
      + ' from your library and playlists?', action: 'Remove',
    accept: () => {
      const removed = new Set(ids)
      if ((current && removed.has(current)) || (playback.pending && removed.has(playback.pending.id))) playback.close()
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
    type: 'confirm', title: 'Clear playlists, file references, settings and history on this device?', action: 'Clear library',
    accept: () => {
      imports.stop()
      playback.close()
      playback.setRepeat('off')
      navigation.clearTrail()
      navigation.setSort('name')
      update(emptyLibrary())
      setHistory({})
      void forgetAccess(store.access, [...store.access.keys()]).catch(saveError)
    },
  })
  const favorite = (id: string) => patch({ favorites: toggle(library.favorites, id) })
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
    ...navigation,
    playback, imports, setQueue, add, changeList, create, removeList, forget, clearHistory, clearLibrary,
    favorite, watched, reorder,
  }
}

export const Workspace = createContext<ReturnType<typeof useWorkspace> | null>(null)
export const useApp = () => useContext(Workspace)!
