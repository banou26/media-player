import type { Bookmark } from '@banou/media-player'

/** A catalogue entry points at a file. Only explicit, reusable network links have a URL on disk. */
export type Media = {
  id: string
  name: string
  added: number
  audio?: boolean
  url?: string
  temporary?: boolean
  folder?: string
  directory?: string
  subtitles?: string[]
  size?: number
  modified?: number
  missing?: boolean
  /** The moments saved in it. */
  bookmarks?: Bookmark[]
}

/** A user-selected root and the subdirectories found on the last refresh. */
export type Folder = { id: string, name: string, directories: string[] }

/** Each playlist keeps its own order, independent of the active queue. */
export type Playlist = { id: string, name: string, ids: string[] }

/** Times are in seconds. A completed item starts at the beginning on the next play. */
export type Progress = { time: number, duration: number, played: number, finished: boolean }

/** Saved separately so regular progress updates never rewrite the whole catalogue. */
export type History = Record<string, Progress>

/** IDs stay local to this browser, including the keys for its directory handles. */
export type Library = {
  media: Media[]
  folders: Folder[]
  playlists: Playlist[]
  queue: string[]
  favorites: string[]
  grid: boolean
  keepHistory: boolean
  sort: Sort
}

export const emptyLibrary = (): Library => ({
  media: [], folders: [], playlists: [], queue: [], favorites: [],
  grid: true, keepHistory: true, sort: 'name',
})

export type Page = 'home' | 'videos' | 'music' | 'links' | 'recent' | 'favorites' |
  { folder: string, directory: string } | { playlist: string }

export type Sort = 'name' | 'descending' | 'added' | 'recent' | 'unwatched' | 'watched'
export type Repeat = 'off' | 'all' | 'one'

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
export const natural = (a: string, b: string) => collator.compare(a, b)
// what no form of Unicode takes apart
const plain: Record<string, string> = { ı: 'i', ς: 'σ', đ: 'd', ł: 'l', ø: 'o' }
/** A text as a search compares it: without case, accents or the width of its letters, however these are stored. */
export const searchable = (text: string) => text.toLowerCase().normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[ıςđłø]/g, letter => plain[letter])
export const fileTitle = (name: string) => name.replace(/\.[a-z\d]{2,5}$/i, '') || name
export const extension = (name: string) => /\.([a-z\d]{2,5})$/i.exec(name)?.[1]?.toUpperCase()
export const timeLabel = (value: number) => {
  // loaded to its end, a film of a minute can be 59.999999 s long
  const seconds = Math.max(Math.floor(value + 0.001), 0)
  const hours = Math.floor(seconds / 3600)
  const pad = (num: number) => String(num).padStart(2, '0')
  return (hours ? hours + ':' : '') + pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60)
}

export const ordered = (items: Media[], sort: Sort, history: History) => {
  const rank = ({ id, added }: Media) => {
    switch (sort) {
      case 'added': return -added
      case 'recent': return -(history[id]?.played ?? 0)
      case 'unwatched': return Number(!!history[id]?.finished)
      case 'watched': return -Number(!!history[id]?.finished)
      default: return 0
    }
  }
  return [...items].sort((a, b) => rank(a) - rank(b)
    || (sort === 'descending' ? -1 : 1) * natural(a.name, b.name))
}

/** Whoever leaves in the credits has seen a video. A song or a recording has to reach its end. */
export const isWatched = (item: Media, time: number, duration: number) =>
  !item.audio && duration - time <= Math.min(duration / 10, 5 * 60)

/** Videos and long recordings pick up where they stopped. A song starts over. */
export const resumable = (item: Media, progress?: Progress) =>
  !!progress && !progress.finished && progress.time > 2 && (!item.audio || progress.duration > 20 * 60)

/** Files that belong together: one directory, or loose files opened at the same moment. */
const place = ({ id, url, folder, directory, added, audio }: Media) =>
  url ? id : [audio ? 'audio' : 'video', folder ?? added, directory].join('/')

/** What to queue when an item is opened away from its own list. */
export const siblings = (media: Media[], item: Media) =>
  ordered(media.filter(other => !other.missing && place(other) === place(item)), 'name', {})

/** Consecutive episodes first differ inside a number, as "Show - 09" and "Show - 10 - Finale" do. */
const sameSeries = (a: string, b: string) => {
  let index = 0
  while (a[index] && a[index] === b[index]) index++
  return /\d/.test(a[index] ?? '') && /\d/.test(b[index] ?? '')
}

/** Everything left unfinished, and the next episode of each series whose latest one was finished. */
export const upNext = (media: Media[], history: History) => {
  const played = ordered(media.filter(item => !item.missing && history[item.id]), 'recent', history)
  const places = new Map<string, Media[]>()
  for (const item of media) {
    const near = places.get(place(item))
    if (near) near.push(item)
    else places.set(place(item), [item])
  }
  const seen = new Set<string>()
  return played.flatMap(item => {
    const unfinished = resumable(item, history[item.id])
    // Opening a file for a second says nothing about where its series stands.
    if (!unfinished && !history[item.id].finished) return []
    const latest = !seen.has(place(item))
    seen.add(place(item))
    if (unfinished) return [item]
    if (!latest || item.audio) return []
    const episodes = siblings(places.get(place(item))!, item)
    const next = episodes[episodes.indexOf(item) + 1]
    if (!next || !sameSeries(item.name.normalize(), next.name.normalize())) return []
    return history[next.id]?.finished || resumable(next, history[next.id]) ? [] : [next]
  })
}

export const toggle = (ids: string[], id: string) => ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id]

/** Extend a selection from the last item picked through this one, in the order shown. */
export const selectThrough = (shown: string[], picked: string[], id: string) => {
  const from = shown.indexOf(picked.at(-1) ?? id)
  const to = shown.indexOf(id)
  const span = from < 0 ? [id] : shown.slice(Math.min(from, to), Math.max(from, to) + 1)
  return [...new Set([...picked, ...span])].filter(key => key !== id).concat(id)
}

/** Move an entry to its final index. Out-of-range keyboard moves do nothing. */
export const move = (ids: string[], from: number, to: number) => {
  if (from === to || from < 0 || to < 0 || from >= ids.length || to >= ids.length) return ids
  const next = [...ids]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

export const append = (ids: string[], more: string[]) => [...new Set([...ids, ...more])]

/** Play next moves existing entries, without duplicating them or interrupting the current one. */
export const playNext = (queue: string[], current: string | undefined, more: string[]) => {
  const incoming = new Set(more)
  if (current) incoming.delete(current)
  const rest = queue.filter(id => !incoming.has(id))
  rest.splice(current ? rest.indexOf(current) + 1 : 0, 0, ...incoming)
  return rest
}

/** What stands before the current entry has had its turn, and moves to the end to come again. The rest stays in place. */
export const enqueue = (queue: string[], current: string | undefined, more: string[]) => {
  const turn = current ? queue.indexOf(current) : 0
  const again = new Set(more)
  return append(queue.filter((id, index) => index >= turn || !again.has(id)), more)
}

export const shuffled = (ids: string[], current?: string) => {
  const result = ids.filter(id => id !== current)
  for (let i = result.length - 1; i > 0; i--) {
    const target = Math.floor(Math.random() * (i + 1))
    const previous = result[i]
    result[i] = result[target]
    result[target] = previous
  }
  return current && ids.includes(current) ? [current, ...result] : result
}

export const step = (ids: string[], id: string, direction: -1 | 1, repeat: Repeat) => {
  const index = ids.indexOf(id)
  if (index < 0) return
  const next = index + direction
  return ids[repeat === 'all' ? (next + ids.length) % ids.length : next]
}

/** A file of an added folder comes and goes with the folder, so by itself only one that is gone from there can be removed. */
export const removable = ({ folder, missing }: Media) => !folder || !!missing

export const removeMedia = (library: Library, removed: Set<string>): Library => {
  const keep = (id: string) => !removed.has(id)
  return {
    ...library,
    media: library.media.filter(item => keep(item.id)),
    favorites: library.favorites.filter(keep),
    queue: library.queue.filter(keep),
    playlists: library.playlists.map(list => ({ ...list, ids: list.ids.filter(keep) })),
  }
}

/** Take what another tab saved, except what belongs to this one: its queue and its unsaved links, in every list they are in. */
export const adopt = (own: Library, saved: Library): Library => {
  const links = own.media.filter(item => item.temporary)
  const media = [...saved.media, ...links]
  const ids = new Set(media.map(item => item.id))
  /** Each link goes behind the entry it stood behind. */
  const rejoin = (list: string[], old: string[] = []) => {
    const next = [...list]
    old.forEach((id, index) => {
      if (links.some(link => link.id === id)) next.splice(next.indexOf(old[index - 1]) + 1, 0, id)
    })
    return next
  }
  return {
    ...saved, media, queue: own.queue.filter(id => ids.has(id)),
    favorites: rejoin(saved.favorites, own.favorites),
    playlists: saved.playlists.map(list => ({ ...list, ids: rejoin(list.ids, own.playlists.find(({ id }) => id === list.id)?.ids) })),
  }
}

const kept = <T>(old: T, next: T) => JSON.stringify(old) === JSON.stringify(next) ? old : next
const alike = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((entry, index) => entry === b[index])

/**
 * Refreshes retain playlist slots for missing files, including files on a temporarily disconnected drive.
 * Entries that did not change keep their identity, so a refresh that finds nothing new returns the same
 * library, which is then not saved again. A file keeps its id if the accents in its path come to be stored
 * another way, as on another disk.
 */
export const mergeMedia = (library: Library, incoming: Media[], folder?: Folder): Library => {
  const found = new Map(incoming.map(item => [item.id, item]))
  const known = new Set(library.media.filter(old => folder && old.folder === folder.id).map(old => old.id))
  const moved = new Map(incoming.filter(item => !known.has(item.id)).map(item => [item.id.normalize(), item]))
  const media = library.media.map(old => {
    const item = found.get(old.id) ?? (known.has(old.id) ? moved.get(old.id.normalize()) : undefined)
    if (!item) return known.has(old.id) && !old.missing ? { ...old, missing: true } : old
    found.delete(item.id)
    return kept(old, { ...item, id: old.id, added: old.added, bookmarks: old.bookmarks })
  })
  media.push(...found.values())
  const folders = library.folders.map(old => folder?.id === old.id ? kept(old, folder) : old)
  if (folder && !folders.some(old => old.id === folder.id)) folders.push(folder)
  return alike(media, library.media) && alike(folders, library.folders) ? library : { ...library, media, folders }
}
