import type { Access, AccessMap } from './files'
import type { Library, History } from './library'

import opfs from '@fkn/lib/opfs'
import { createStore, delMany, entries, get, set } from 'idb-keyval'

import { settings } from '../settings'
import { emptyLibrary, removeMedia } from './library'

const cataloguePath = 'library-v1.json'
const historyPath = 'history-v1.json'
const handles = createStore('player-access', 'handles')
const fallback = createStore('player-library', 'documents')
const tabs = new BroadcastChannel('player-library')

type Change = { library?: Library, history?: History, access?: [id: string, access: Access] }

/** Before 2026-12-23 the library's file held the player's settings too, the untouched ones at these values. */
const formerSettings = {
  autoplayNext: ['autoplayNext', true], ambient: ['ambientMode', true], normalize: ['normalizeVolume', true], volume: ['volume', 1],
  audioLanguage: ['audioLanguage', undefined], subtitleLanguage: ['subtitleLanguage', undefined],
  alwaysShowSubtitles: ['alwaysShowSubtitles', undefined],
} as const
const splitSettings = (saved: Record<string, unknown>) => {
  const entries = Object.entries(formerSettings).filter(([name]) => name in saved)
  return {
    chosen: Object.fromEntries(entries.filter(([name, [, untouched]]) => saved[name] !== untouched).map(([name, [now]]) => [now, saved[name]])),
    library: Object.fromEntries(Object.entries(saved).filter(([name]) => !(name in formerSettings))),
    moved: !!entries.length,
  }
}

/** The FKN device filesystem owns the catalogue. IndexedDB can also round-trip Chrome's native handles. */
export const openLibrary = async () => {
  const useFiles = await opfs.available()
  if (useFiles) await opfs.mount()
  const read = async (path: string) => {
    const json = useFiles
      ? opfs.existsSync(path) && opfs.readFileSync(path, 'utf8')
      : await get<string>(path, fallback)
    return json ? JSON.parse(String(json)) : undefined
  }
  const former = splitSettings(await read(cataloguePath) ?? {})
  const data: Library = { ...emptyLibrary(), ...former.library }
  const history: History = await read(historyPath) ?? {}
  if (![data.media, data.folders, data.playlists, data.queue, data.favorites].every(Array.isArray)
    || !history || typeof history !== 'object') throw new Error('Invalid library')

  const saved = await entries<string, Access>(handles).catch(() => [])
  const access: AccessMap = new Map(saved)
  let writing = Promise.resolve()
  const write = (path: string, value: unknown) => {
    const text = JSON.stringify(value)
    if (!useFiles) return set(path, text, fallback)
    opfs.writeFileSync(path, text)
    writing = writing.then(opfs.flush, opfs.flush)
    return writing
  }
  if (former.moved) {
    settings.change(former.chosen)
    void write(cataloguePath, data).catch(() => {})
  }
  return {
    data, history, access,
    save: (next: Library) => {
      const temporary = new Set(next.media.filter(item => item.temporary).map(item => item.id))
      const library = temporary.size ? removeMedia(next, temporary) : next
      tabs.postMessage({ library } satisfies Change)
      return write(cataloguePath, library)
    },
    remember: (next: History) => {
      tabs.postMessage({ history: next } satisfies Change)
      return write(historyPath, next)
    },
    /** Every save writes a whole file, so a tab that misses another's change would later erase it. */
    follow: (apply: (change: Change) => void) => {
      const receive = ({ data: change }: MessageEvent<Change>) => {
        if (change.access) access.set(...change.access)
        apply(change)
      }
      tabs.addEventListener('message', receive)
      return () => tabs.removeEventListener('message', receive)
    },
  }
}

export type Collection = Awaited<ReturnType<typeof openLibrary>>

/** A wrapped picker result is a snapshot, so never copy its contents into the handle store. */
export const rememberAccess = async (map: AccessMap, id: string, access: Access) => {
  map.set(id, access)
  if (!('kind' in access.entry)) return
  const saved = { entry: access.entry, subtitles: access.subtitles?.filter(item => 'kind' in item) }
  try {
    tabs.postMessage({ access: [id, saved] } satisfies Change)
    await set(id, saved, handles)
  } catch (cause) {
    if (!(cause instanceof DOMException && cause.name === 'DataCloneError')) throw cause
  }
}

export const forgetAccess = (map: AccessMap, ids: string[]) => {
  for (const id of ids) map.delete(id)
  return delMany(ids, handles)
}
