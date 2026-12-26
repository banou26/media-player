import type { Folder, Media } from './library'

import { isSubtitleFile } from '@banou/media-player'

import { languageOf } from '../lib/language'
import { SUBTITLE_NOTE } from '../lib/utils/external-subtitles'
import { fileTitle, natural } from './library'

export type LocalFile = File | FileSystemFileHandle
export type Entry = LocalFile | FileSystemDirectoryHandle
/** Only native handles can be reopened after the tab closes. Files stay in memory. */
export type Access = { entry: Entry, subtitles?: LocalFile[] }
export type AccessMap = Map<string, Access>
type Directory = FileSystemDirectoryHandle & { values: () => AsyncIterableIterator<FileSystemDirectoryHandle | FileSystemFileHandle> }

const video = /\.(?:mkv|mk3d|mp4|m4v|mov|webm|avi|ts|m2ts|mts|m2t|tp|trp|flv|ogv|ogm|mpg|mpeg|mpe|m2v|vob|3gp|3g2|wmv|asf|divx|dv|mxf|f4v|rm|rmvb|av1|wtv|3gpp|3gp2|qt|wm|dvr-ms|m1v|mp2v|mpv2|mp4v|vro|evo|tod|dav|264|h264|avc|265|h265|hevc)$/i
const audio = /\.(?:m4a|m4b|m4r|mp3|mp2|mpga|opus|flac|ogg|oga|aac|wav|w64|weba|aiff|aif|aifc|alac|caf|wma|mka|ape|wv|tta|tak|mpc|ac3|eac3|ec3|dts|dtshd|thd|mlp|shn|dsf|dff|amr|awb|3ga|au|oma|aa3|ra|mp1|mpa|adt|adts|a52|snd|voc)$/i

export const isFolder = (entry: Entry): entry is FileSystemDirectoryHandle => 'kind' in entry && entry.kind === 'directory'
export const asFile = (entry: LocalFile) => 'getFile' in entry ? entry.getFile() : Promise.resolve(entry)
export const isSubtitle = (entry: LocalFile) => isSubtitleFile({ name: entry.name, type: 'type' in entry ? entry.type : '' })
export const isAudio = (name: string, type = '') => audio.test(name) || type.startsWith('audio/')
export const isPlayable = (name: string, type = '') =>
  video.test(name) || isAudio(name, type) || (type.startsWith('video/') && type !== 'video/mp2t' && !isSubtitleFile({ name, type }))

const languageCode = /[._ [(-]+[a-z]{2,3}(?:[-_](?:[a-z]{2,4}|\d{3}))?[\])]?$/i
// Film.Brazilian Portuguese, Film.Spanish (Latin America), Film [French] and Film - French
const lastParts = [/[._]+([^._]+)$/, /[._ ]*[[(]([^[(]+)[\])]$/, /[ -]+([^ -]+)$/]

/** A subtitle's name without its last part, where that can be a language or a note on the track. */
const shorten = (stem: string) => {
  const end = SUBTITLE_NOTE.exec(stem) ?? languageCode.exec(stem)
    ?? lastParts.map(part => part.exec(stem)).find(part => part && languageOf({ title: part[1] }))
  return end ? stem.slice(0, -end[0].length) : stem
}

/**
 * Match by name, preferring the longest complete stem before a language suffix. Inside a subtitle folder
 * the name can be just a language, so its own folder decides next, then the only video there is.
 */
const pairSubtitles = <Track>(media: string[], tracks: [path: string, track: Track][]) => {
  const pairs = new Map<string, Track[]>()
  const stems = new Map(media.map(name => [fileTitle(name).normalize().toLowerCase(), name]))
  const videos = media.filter(name => !isAudio(name))
  const match = (text: string): string | undefined => {
    const stem = text.toLowerCase()
    const shorter = shorten(stem)
    return stems.get(stem) ?? (shorter === stem ? undefined : match(shorter))
  }
  for (const [path, track] of tracks) {
    const [name, parent] = path.normalize().split('/').reverse()
    const target = match(fileTitle(name))
      ?? (parent ? match(parent) ?? (videos.length === 1 ? videos[0] : undefined) : undefined)
    if (target) pairs.set(target, [...pairs.get(target) ?? [], track])
  }
  return pairs
}

/** What a directory shows. Below the chosen folder, one that cannot be read, such as a drive's lost+found, counts as empty. */
async function* children(dir: FileSystemDirectoryHandle, signal: AbortSignal, chosen = false) {
  try {
    for await (const child of (dir as Directory).values()) {
      signal.throwIfAborted()
      if (!child.name.startsWith('.')) yield child
    }
  } catch (cause) {
    signal.throwIfAborted()
    if (chosen) throw cause
  }
}

const subtitleFolder = /^(?:subs?|subtitles?)$/i

/** Subs/English.srt, or Subs/Episode 1/English.srt. Paths are relative to the folder that holds Subs. */
const nestedSubtitles = async (dir: FileSystemDirectoryHandle, path: string, signal: AbortSignal): Promise<string[]> => {
  const paths: string[] = []
  for await (const child of children(dir, signal)) {
    if (child.kind === 'directory') paths.push(...await nestedSubtitles(child, path + child.name + '/', signal))
    else if (isSubtitle(child)) paths.push(path + child.name)
  }
  return paths
}

/** Enumerate names and handles only. No media bytes or subtitle text are read during a scan. */
export const scanFolder = async (
  root: FileSystemDirectoryHandle, id: string, signal: AbortSignal, progress: (count: number) => void,
) => {
  const items: Media[] = []
  const directories = new Set<string>()
  const remaining: [FileSystemDirectoryHandle, string][] = [[root, '']]
  const added = Date.now()
  for (const [dir, path] of remaining) {
    signal.throwIfAborted()
    const media: string[] = []
    const subtitles: string[] = []
    for await (const child of children(dir, signal, dir === root)) {
      const { name } = child
      if (child.kind === 'directory') {
        remaining.push([child, path + name + '/'])
        if (subtitleFolder.test(name)) subtitles.push(...await nestedSubtitles(child, name + '/', signal))
      } else if (isSubtitle(child)) subtitles.push(name)
      else if (isPlayable(name)) {
        media.push(name)
        if ((items.length + media.length) % 100 === 0) progress(items.length + media.length)
      }
    }
    const pairs = pairSubtitles(media, subtitles.map(track => [track, track]))
    for (const name of media) {
      items.push({
        name, id: id + '/' + path + name, folder: id, directory: path, added,
        audio: isAudio(name), subtitles: pairs.get(name)?.sort(natural),
      })
    }
    // Only folders that lead to media are worth opening.
    for (let end = path.indexOf('/'); media.length && end >= 0; end = path.indexOf('/', end + 1)) {
      directories.add(path.slice(0, end + 1))
    }
  }
  const folder: Folder = { name: root.name, id, directories: [...directories].sort(natural) }
  return { folder, items }
}

/** Loose imports can explicitly pair a differently named subtitle with one video. */
export const importFiles = async (files: LocalFile[]) => {
  const subtitles = files.filter(isSubtitle)
  const candidates = files.filter(file => !isSubtitle(file))
  // the picker of an iPhone gives them in no order (iOS 26.5)
  const media = candidates.filter(file => isPlayable(file.name, 'type' in file ? file.type : '')).sort((a, b) => natural(a.name, b.name))
  const pairs = pairSubtitles(media.map(file => file.name), subtitles.map(file => [file.name, file]))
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

type Permission = (options: { mode: 'read' }) => Promise<PermissionState>
type Guarded = Entry & { queryPermission?: Permission, requestPermission?: Permission }

/** Whether a saved handle can be read now, without asking. A snapshot has no permission to query. */
export const canRead = async (entry: Entry) => await (entry as Guarded).queryPermission?.({ mode: 'read' }) === 'granted'

/** Resolves to whether the browser had to ask first. */
export const requestRead = async (entry: Entry) => {
  const handle: Guarded = entry
  if (!handle.requestPermission || await canRead(handle)) return false
  if (await handle.requestPermission({ mode: 'read' }) !== 'granted') {
    throw new DOMException('Read permission required', 'NotAllowedError')
  }
  return true
}

const fileAt = async (root: FileSystemDirectoryHandle, path: string) => {
  const parts = path.split('/')
  const name = parts.pop()!
  let parent = root
  for (const part of parts) parent = await parent.getDirectoryHandle(part)
  return parent.getFileHandle(name)
}

/** Whether a folder can still be read. One that was moved cannot, nor one on a drive that is away. */
export const isThere = async (entry: Entry) =>
  isFolder(entry) && (entry as Directory).values().next().then(() => true, () => false)

/** Each change on the disk ends a `File` (Chromium 151, WebKit 26.5), as while a film is still being downloaded. A handle gives a new one. */
const open = async (entry: LocalFile) => {
  const file = await asFile(entry)
  const { name, size: length } = file
  let latest = file
  const part = (offset: number, size: number) => latest.slice(offset, Math.min(offset + size, length)).arrayBuffer()
  const read = (offset: number, size: number) => part(offset, size).catch(async () => {
    latest = await asFile(entry)
    return part(offset, size)
  })
  return { file, source: { name, length, read } }
}

export const resolveFile = async (item: Media, { entry, subtitles = [] }: Access) => {
  if (!isFolder(entry)) return { ...await open(entry), subtitles }
  const path = item.directory ?? ''
  const film = await open(await fileAt(entry, path + item.name))
  const tracks = await Promise.all((item.subtitles ?? []).slice(0, 32).map(track => fileAt(entry, path + track).catch(() => null)))
  return { ...film, subtitles: tracks.filter(track => track !== null) }
}

/** Percent encoded text as it reads. What cannot be decoded stays as it is. */
export const decoded = (text: string) => {
  try { return decodeURIComponent(text) } catch { return text }
}

/** Direct links, credentials and temporary share addresses must never become saved library entries. */
export const networkItem = (value: string, save = false) => {
  const url = new URL(value)
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error('Use an HTTP or HTTPS link')
  const name = decoded(url.pathname.split('/').pop() || url.hostname)
  const temporary = !save || !!url.search || !!url.hash
  const id = temporary ? crypto.randomUUID() : 'url/' + url.href
  return { id, name, url: url.href, added: Date.now(), audio: isAudio(name), temporary }
}
