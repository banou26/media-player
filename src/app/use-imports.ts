import type { Dispatch, SetStateAction } from 'react'
import type { AccessMap, Entry, LocalFile } from './files'
import type { Folder, Library, Media, Page } from './library'
import type { Playback, Reconnect } from './use-playback'

import { useEffect, useRef, useState } from 'react'
import { showDirectoryPicker, showOpenFilePicker } from '@banou/ponyfill/file-system'

import { warmDecoder } from '../asset-urls'
import { asFile, canRead, importFiles, isFolder, isSubtitle, networkItem, requestRead, scanFolder } from './files'
import { mergeMedia, natural } from './library'
import { isPlaylist, parsePlaylist, readPlaylist } from './playlists'
import { rememberAccess } from './storage'

export type Destination = 'play' | 'library' | 'queue' | { playlist: string }
type Options = {
  library: Library
  access: AccessMap
  update: Dispatch<SetStateAction<Library>>
  go: (page: Page) => void
  notify: (message: string) => void
  playback: Playback
  add: (ids: string[], destination: 'queue' | { playlist: string }) => void
}

/** The folder a chosen one was before, for a browser that keeps no handle: it has the same name and most of the files. */
const formerly = (library: Library, access: AccessMap, chosen: Folder, items: Media[]) => {
  const pathIn = (root: Folder, item: Media) => item.id.slice(root.id.length).normalize()
  const paths = new Set(items.map(item => pathIn(chosen, item)))
  return library.folders.find(folder => {
    if (access.has(folder.id) || folder.name.normalize() !== chosen.name.normalize()) return false
    const files = library.media.filter(item => item.folder === folder.id && !item.missing)
    return files.filter(item => paths.has(pathIn(folder, item))).length > files.length / 2
  })
}

const cancelled = (cause: unknown) => cause instanceof DOMException && cause.name === 'AbortError'
const subtitleTypes = [{ description: 'Subtitles', accept: { 'text/plain': ['.srt', '.vtt', '.ass', '.ssa'] } }]

/** Pickers run directly from gestures. Only explicit open actions can ask for renewed access. */
export const useImports = ({ access, library, update, go, notify, playback, add }: Options) => {
  const { folders } = library
  const [scanning, setScanning] = useState<{ name: string, count: number }>()
  const scanningRef = useRef<AbortController | null>(null)
  const now = useRef(library)
  now.current = library
  useEffect(() => () => scanningRef.current?.abort(), [])
  const stop = () => scanningRef.current?.abort()
  const save = (id: string, ref: Parameters<typeof rememberAccess>[2]) => {
    void rememberAccess(access, id, ref).catch(() => notify('Choose the files again next time to reconnect.'))
  }

  const openFolder = async (root: FileSystemDirectoryHandle, destination: Destination, existing?: Folder, request?: Reconnect) => {
    stop()
    const controller = new AbortController()
    scanningRef.current = controller
    const report = (count: number) => setScanning({ name: root.name, count })
    report(0)
    try {
      let id = existing?.id
      if (!id) {
        for (const folder of folders) {
          const old = access.get(folder.id)?.entry
          if (old && isFolder(old) && await root.isSameEntry(old).catch(() => false)) {
            id = folder.id
            break
          }
        }
      }
      const scan = (id: string) => scanFolder(root, id, controller.signal, report)
      let { folder, items } = await scan(id ?? crypto.randomUUID())
      if (!id) {
        id = formerly(now.current, access, folder, items)?.id
        if (id) ({ folder, items } = await scan(id))
      }
      controller.signal.throwIfAborted()
      // removed in the meantime
      if (id && !now.current.folders.some(known => known.id === id)) return
      if (!folder.name) return notify('Choose a folder that contains media.')
      const files = mergeMedia(now.current, items, folder).media.filter(item => item.folder === folder.id && !item.missing)
      const found = request && files.find(item => item.id === request.item.id)
      if (request && !found) return notify('File missing. Select the folder that contains it.')
      save(folder.id, { entry: root })
      update(lib => mergeMedia(lib, items, folder))
      if (request && found) void playback.play(found, request.queue, request.resume)
      else if (existing) notify('Folder refreshed')
      else if (destination === 'play' || destination === 'library') go({ folder: folder.id, directory: '' })
      else if (files.length) {
        add(files.sort((a, b) => natural(a.directory!, b.directory!) || natural(a.name, b.name)).map(item => item.id), destination)
      } else notify('No media in this folder')
    } catch (cause) {
      if (!cancelled(cause)) notify('Could not read the folder. Choose it again.')
    } finally {
      if (scanningRef.current === controller) {
        scanningRef.current = null
        setScanning(undefined)
      }
    }
  }

  const chooseFolder = async (existing?: Folder, request?: Reconnect) => {
    warmDecoder()
    try {
      const root = await showDirectoryPicker({ id: 'player-folders', mode: 'read' })
      if (existing && root.name.normalize() !== existing.name.normalize()) return notify('Choose “' + existing.name + '” to reconnect.')
      await openFolder(root, 'library', existing, request)
    } catch (cause) {
      if (!cancelled(cause)) notify('Folder unavailable. Try opening files instead.')
    }
  }

  const refresh = async (folder: Folder) => {
    const root = access.get(folder.id)?.entry
    if (!root || !isFolder(root) || !('requestPermission' in root)) return chooseFolder(folder)
    try {
      await requestRead(root)
      await openFolder(root, 'library', folder)
    } catch (cause) {
      if (!cancelled(cause)) notify('Access denied. Reconnect the folder to try again.')
    }
  }

  const receive = (items: Media[], destination: Destination) => {
    update(lib => mergeMedia(lib, items))
    const ids = items.map(item => item.id)
    if (destination === 'play') void playback.play(items[0], ids)
    else if (destination === 'library') go(items[0].audio ? 'music' : 'videos')
    else add(ids, destination)
  }

  const importList = async (input: File | string, companions: LocalFile[] = []) => {
    try {
      const { name, text, base } = await readPlaylist(input)
      const local = await importFiles(companions)
      const combined = mergeMedia(library, local.items)
      const { ids, added, missing } = parsePlaylist(text, combined.media, folders, base)
      if (!ids.length) return notify('No matches. Add the media folder first or open a stream link.')
      const listId = crypto.randomUUID()
      local.access.forEach((ref, id) => save(id, ref))
      update(lib => {
        const next = mergeMedia(lib, [...local.items, ...added])
        let unique = name
        for (let n = 2; lib.playlists.some(p => p.name.normalize() === unique.normalize()); n++) unique = name + ' (' + n + ')'
        return { ...next, playlists: [...lib.playlists, { id: listId, name: unique, ids }] }
      })
      playback.setExpanded(false)
      go({ playlist: listId })
      if (missing) notify('Skipped ' + missing + ' unavailable playlist entries.')
    } catch {
      notify('Could not read the playlist. Choose an M3U file or open a stream link.')
    }
  }

  /** Pick up new files on opening, on return to the tab and once playing renews access. This never asks. */
  const sync = async () => {
    if (scanningRef.current) return
    const controller = new AbortController()
    scanningRef.current = controller
    for (const { id } of folders) {
      const root = access.get(id)?.entry
      if (!root || !isFolder(root)) continue
      try {
        if (!await canRead(root)) continue
        const { folder, items } = await scanFolder(root, id, controller.signal, () => {})
        update(lib => lib.folders.some(known => known.id === id) ? mergeMedia(lib, items, folder) : lib)
      } catch { /* A disconnected drive keeps its entries. An aborted scan was replaced by one the user started. */ }
    }
    if (scanningRef.current === controller) scanningRef.current = null
  }
  const latest = useRef(sync)
  latest.current = sync
  useEffect(() => {
    const check = () => { if (document.visibilityState === 'visible') void latest.current() }
    check()
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [playback.playing])

  const choosePlaylist = async () => {
    try {
      const [file] = await showOpenFilePicker({
        id: 'player-lists', types: [{ description: 'Playlists', accept: { 'audio/x-mpegurl': ['.m3u', '.m3u8'] } }],
      })
      if (file) await importList(await file.getFile())
    } catch (cause) {
      if (!cancelled(cause)) notify('Could not read the playlist.')
    }
  }

  const openFiles = async (files: LocalFile[], destination: Destination = 'play', request?: Reconnect) => {
    if (!files.length) return
    try {
      const list = files.find(file => isPlaylist(file.name))
      if (list && !request) return await importList(await asFile(list), files.filter(file => file !== list))
      if (files.every(isSubtitle)) return await playback.addSubtitles(files)
      const result = await importFiles(files)
      if (!result.items.length) return notify('Choose a video or audio file.')
      if (request) {
        const replacing = request.item
        const item = result.items[0]
        if (item.name.normalize() !== replacing.name.normalize() || item.size !== replacing.size) return notify('Choose “' + replacing.name + '” to reconnect.')
        save(replacing.id, result.access.get(item.id)!)
        void playback.play(replacing, request.queue, request.resume)
        return
      }
      result.access.forEach((ref, id) => save(id, ref))
      receive(result.items, destination)
      if (result.skipped) notify('Skipped ' + result.skipped + ' unsupported file' + (result.skipped === 1 ? '' : 's'))
    } catch { notify('Could not read the files. Choose them again.') }
  }

  const chooseFiles = async (destination: Destination = 'play', replacing?: Reconnect) => {
    warmDecoder()
    try {
      const files = await showOpenFilePicker({ multiple: !replacing, id: 'player-files' })
      await openFiles(files, destination, replacing)
    } catch (cause) {
      if (!cancelled(cause)) notify('Could not open the file picker. Try dropping files here.')
    }
  }

  const chooseSubtitles = async () => {
    try {
      const files = await showOpenFilePicker({ multiple: true, id: 'player-subtitles', types: subtitleTypes })
      await playback.addSubtitles(files.filter(isSubtitle))
    } catch (cause) {
      if (!cancelled(cause)) notify('Could not open subtitles. Try dropping them on the video.')
    }
  }

  const link = (value: string, save = false) => {
    try {
      receive([networkItem(new URL(value, location.href).href, save)], 'play')
      return true
    } catch {
      notify('Enter an HTTP or HTTPS media link.')
      return false
    }
  }

  const drop = async (transfer: DataTransfer, destination: Destination) => {
    const picked = await droppedEntries(transfer)
    for (const item of picked) if (item && isFolder(item)) await openFolder(item, destination)
    const files = picked.filter(item => item && !isFolder(item)) as LocalFile[]
    if (files.length) await openFiles(files, destination)
    if (!picked.length || picked.includes(null)) notify('Choose a folder with Add folder.')
  }

  return { chooseFiles, openFiles, chooseFolder, choosePlaylist, chooseSubtitles, importList, refresh, link, drop, scanning, stop }
}

type DropItem = DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> }

/** Every handle request must begin in the drop event, before the first await. A folder without a handle is null. */
const droppedEntries = (transfer: DataTransfer) => {
  const items: DropItem[] = Array.from(transfer.items).filter(item => item.kind === 'file')
  return Promise.all(items.map(async item => {
    const file = item.webkitGetAsEntry()?.isDirectory ? null : item.getAsFile()
    try { return (await item.getAsFileSystemHandle?.() ?? file) as Entry | null } catch { return file }
  }))
}
