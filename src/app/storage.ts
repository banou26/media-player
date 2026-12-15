import type { Access, AccessMap } from './files'
import type { Library, History } from './library'

import opfs from '@fkn/lib/opfs'
import { createStore, delMany, entries, get, set } from 'idb-keyval'

import { emptyLibrary, removeMedia } from './library'

const cataloguePath = 'library-v1.json'
const historyPath = 'history-v1.json'
const handles = createStore('player-access', 'handles')
const fallback = createStore('player-library', 'documents')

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
  const data: Library = { ...emptyLibrary(), ...await read(cataloguePath) }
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
  return {
    data, history, access,
    save: (next: Library) => {
      const temporary = new Set(next.media.filter(item => item.temporary).map(item => item.id))
      return write(cataloguePath, temporary.size ? removeMedia(next, temporary) : next)
    },
    remember: (next: History) => write(historyPath, next),
  }
}

export type Collection = Awaited<ReturnType<typeof openLibrary>>

/** A wrapped picker result is a snapshot, so never copy its contents into the handle store. */
export const rememberAccess = async (map: AccessMap, id: string, access: Access) => {
  map.set(id, access)
  if (!('kind' in access.entry)) return
  const subtitles = access.subtitles?.filter(item => 'kind' in item)
  try {
    await set(id, { entry: access.entry, subtitles }, handles)
  } catch (cause) {
    if (!(cause instanceof DOMException && cause.name === 'DataCloneError')) throw cause
  }
}

export const forgetAccess = (map: AccessMap, ids: string[]) => {
  for (const id of ids) map.delete(id)
  return delMany(ids, handles)
}
