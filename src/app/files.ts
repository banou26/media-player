import type { Folder, Media } from './library'

import { isSubtitleFile } from '@banou/media-player'

import { fileTitle, natural } from './library'

export type LocalFile = File | FileSystemFileHandle
export type Entry = LocalFile | FileSystemDirectoryHandle
/** Only native handles can be reopened after the tab closes. Files stay in memory. */
export type Access = { entry: Entry, subtitles?: LocalFile[] }
export type AccessMap = Map<string, Access>
type Directory = FileSystemDirectoryHandle & { values: () => AsyncIterableIterator<FileSystemDirectoryHandle | FileSystemFileHandle> }

const video = /\.(?:mkv|mp4|m4v|mov|webm|avi|ts|m2ts|mts|flv|ogv|mpg|mpeg|vob|3gp|wmv|asf|divx|mxf|f4v|rmvb|av1|m2v)$/i
const audio = /\.(?:m4a|mp3|opus|flac|ogg|oga|aac|wav|weba|aiff|alac|m4b|wma)$/i

export const isFolder = (entry: Entry): entry is FileSystemDirectoryHandle => 'kind' in entry && entry.kind === 'directory'
export const asFile = (entry: LocalFile) => 'getFile' in entry ? entry.getFile() : Promise.resolve(entry)
export const isSubtitle = (entry: LocalFile) => isSubtitleFile({ name: entry.name, type: 'type' in entry ? entry.type : '' })
export const isAudio = (name: string, type = '') => audio.test(name) || type.startsWith('audio/')
export const isPlayable = (name: string, type = '') =>
  video.test(name) || isAudio(name, type) || (type.startsWith('video/') && type !== 'video/mp2t' && !isSubtitleFile({ name, type }))

/** Match within a single directory, preferring the longest complete stem before a language suffix. */
const pairSubtitles = (media: LocalFile[], subtitles: LocalFile[]) => {
  const pairs = new Map<string, LocalFile[]>()
  const stems = new Map(media.map(item => [fileTitle(item.name).toLowerCase(), item.name]))
  for (const file of subtitles) {
    let stem = fileTitle(file.name).toLowerCase()
    while (stem) {
      const target = stems.get(stem)
      if (target) {
        pairs.set(target, [...pairs.get(target) ?? [], file])
        break
      }
      const shorter = stem.replace(/[._ -](?:[a-z]{2,3}(?:[-_][a-z]{2,4})?|forced|sdh|default|cc|signs|english|japanese)$/i, '')
      if (shorter === stem) break
      stem = shorter
    }
  }
  return pairs
}

/** Enumerate names and handles only. No media bytes or subtitle text are read during a scan. */
export const scanFolder = async (
  root: FileSystemDirectoryHandle, id: string, signal: AbortSignal, progress: (count: number) => void,
) => {
  const folder: Folder = { name: root.name, id, directories: [] }
  const items: Media[] = []
  const remaining: [FileSystemDirectoryHandle, string][] = [[root, '']]
  const added = Date.now()
  for (const [dir, path] of remaining) {
    signal.throwIfAborted()
    const media: FileSystemFileHandle[] = []
    const subtitles: FileSystemFileHandle[] = []
    for await (const child of (dir as Directory).values()) {
      signal.throwIfAborted()
      if (child.name.startsWith('.')) continue
      if (child.kind === 'directory') {
        const sub = path + child.name + '/'
        remaining.push([child, sub])
        folder.directories.push(sub)
      } else if (isSubtitle(child)) subtitles.push(child)
      else if (isPlayable(child.name)) {
        media.push(child)
        if ((items.length + media.length) % 100 === 0) progress(items.length + media.length)
      }
    }
    const pairs = pairSubtitles(media, subtitles)
    for (const { name } of media) {
      items.push({
        name, id: id + '/' + path + name, folder: id, directory: path, added,
        audio: isAudio(name), subtitles: pairs.get(name)?.map(file => file.name).sort(natural),
      })
    }
  }
  folder.directories.sort(natural)
  return { folder, items }
}

/** Loose imports can explicitly pair a differently named subtitle with one video. */
export const importFiles = async (files: LocalFile[]) => {
  const subtitles = files.filter(isSubtitle)
  const candidates = files.filter(file => !isSubtitle(file))
  const media = candidates.filter(file => isPlayable(file.name, 'type' in file ? file.type : ''))
  const pairs = pairSubtitles(media, subtitles)
  const items: Media[] = []
  const access: AccessMap = new Map()
  const added = Date.now()
  for (const entry of media) {
    const file = await asFile(entry)
    const { size, name, lastModified: modified } = file
    const id = ['file', size, modified, name].join('/')
    const tracks = media.length === 1 ? subtitles : pairs.get(name)
    if (access.has(id)) continue
    access.set(id, { entry, subtitles: tracks })
    items.push({ id, name, size, modified, added, audio: isAudio(name, file.type), subtitles: tracks?.map(s => s.name) })
  }
  return { access, items, subtitles, skipped: candidates.length - media.length }
}

export const requestRead = async (entry: Entry) => {
  const handle = entry as Entry & { requestPermission?: (options: { mode: 'read' }) => Promise<PermissionState> }
  if (handle.requestPermission && await handle.requestPermission({ mode: 'read' }) !== 'granted') {
    throw new DOMException('Read permission required', 'NotAllowedError')
  }
}

export const resolveFile = async (item: Media, access: Access) => {
  if (!isFolder(access.entry)) return { file: await asFile(access.entry), subtitles: access.subtitles ?? [] }
  let parent = access.entry
  for (const part of (item.directory ?? '').split('/').filter(Boolean)) parent = await parent.getDirectoryHandle(part)
  const file = await (await parent.getFileHandle(item.name)).getFile()
  const subtitles = await Promise.all((item.subtitles ?? []).slice(0, 32).map(name => parent.getFileHandle(name).catch(() => null)))
  return { file, subtitles: subtitles.filter(s => s !== null) }
}

/** Direct links, credentials and temporary share addresses must never become saved library entries. */
export const networkItem = (value: string, save = false) => {
  const url = new URL(value)
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error('Use an HTTP or HTTPS link')
  const tail = url.pathname.split('/').pop() || url.hostname
  let name = tail
  try { name = decodeURIComponent(tail) } catch {}
  const temporary = !save || !!url.search || !!url.hash
  const id = temporary ? crypto.randomUUID() : 'url/' + url.href
  return { id, name, url: url.href, added: Date.now(), audio: isAudio(name), temporary }
}
