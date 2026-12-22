import type { Folder, Media, Playlist } from './library'

import { decodeText } from '../lib/utils/decode-text'
import { decoded, networkItem } from './files'
import { fileTitle } from './library'

const MAX_BYTES = 4 * 1024 * 1024
export const isPlaylist = (name: string) => /\.m3u8?$/i.test(name)
export const isStream = (url: string) => /\.m3u8$/i.test(new URL(url).pathname)

const relativePath = (item: Media, roots: Map<string, string>) =>
  './' + (item.folder ? roots.get(item.folder) + '/' + (item.directory ?? '') : '') + item.name

/** No absolute disk paths, local handles or temporary link parameters in exported playlists. */
export const formatPlaylist = (media: Media[], folders: Folder[]) => {
  const roots = new Map(folders.map(folder => [folder.id, folder.name]))
  const lines = ['#EXTM3U']
  for (const item of media) {
    if (item.temporary) continue
    const path = item.url ?? relativePath(item, roots)
    if (/[\r\n]/.test(path)) continue
    lines.push('#EXTINF:-1,' + item.name.replace(/[\r\n]/g, ' '), path)
  }
  return lines.length > 1 ? lines.join('\n') + '\n' : ''
}

export const downloadPlaylist = (playlist: Playlist, media: Media[], folders: Folder[]) => {
  const data = formatPlaylist(media, folders)
  if (!data) return false
  const url = URL.createObjectURL(new Blob([data], { type: 'audio/x-mpegurl;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.download = playlist.name + '.m3u8'
  anchor.href = url
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return true
}

/** A path, then what is left of it as its folders are dropped one by one from the front. */
function* endings(path: string) {
  let ending = path.normalize().replaceAll('\\', '/')
  yield ending
  while (ending.includes('/')) yield ending = ending.slice(ending.indexOf('/') + 1)
}

/**
 * Lists come from other programs and computers, so a line means the file that shares its longest ending, or none if several do.
 * The file whose whole path it is, with or without the folder's name, goes first: that path can exist again deeper, as in a backup.
 */
const localFiles = (media: Media[], folders: Folder[]) => {
  const roots = new Map(folders.map(folder => [folder.id, folder.name]))
  const whole = new Map<string, string | null>()
  const ids = new Map<string, string | null>()
  for (const item of media) {
    if (item.url) continue
    const paths = [...endings(relativePath(item, roots))]
    // a name alone can be that of any file
    for (const path of paths.slice(1, 3)) if (path.includes('/')) whole.set(path, whole.has(path) ? null : item.id)
    for (const path of paths) ids.set(path, ids.has(path) ? null : item.id)
  }
  return (path: string) => {
    const [line] = endings(path.replace(/^\.[\\/]/, ''))
    if (whole.get(line)) return whole.get(line)
    for (const ending of endings(path)) if (ids.has(ending)) return ids.get(ending)
  }
}

/** Import only references. Unresolved or ambiguous files are skipped, and links wait for an explicit play. */
export const parsePlaylist = (body: string, media: Media[], folders: Folder[], base?: string) => {
  if (/^#EXT-X-/im.test(body)) throw new Error('Open an HLS stream with its web link.')
  const find = localFiles(media, folders)
  const added = new Map<string, Media>()
  const ids = new Set<string>()
  let missing = 0
  let title = ''
  for (const raw of body.split(/[\r\n]+/)) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#')) {
      // the title follows the first comma outside quotes
      if (line.startsWith('#EXTINF:')) title = /^[^",]*(?:"[^"]*"[^",]*)*,(.*)/.exec(line)?.[1].trim() ?? ''
      continue
    }
    if (base || /^https?:\/\//i.test(line)) {
      try {
        const url = new URL(line, base)
        const item = networkItem(url.href, true)
        if (title) item.name = title
        ids.add(item.id)
        added.set(item.id, item)
      } catch { missing++ }
    } else {
      const id = find(line) ?? find(decoded(line))
      if (id) ids.add(id)
      else missing++
    }
    title = ''
  }
  return { ids: [...ids], added: [...added.values()], missing }
}

const readRemote = async (url: string) => {
  const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(15_000) })
  if (!response.ok || !response.body) throw new Error('Could not load playlist.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) return { text: text + decoder.decode(), base: response.url }
    size += value.byteLength
    if (size > MAX_BYTES) {
      void reader.cancel()
      throw new Error('Playlist is too large.')
    }
    text += decoder.decode(value, { stream: true })
  }
}

export const readPlaylist = async (input: File | string) => {
  if (typeof input !== 'string') {
    if (input.size > MAX_BYTES) throw new Error('Playlist is too large.')
    return { name: fileTitle(input.name), text: decodeText(await input.arrayBuffer()), base: undefined }
  }
  return { name: fileTitle(networkItem(input).name), ...await readRemote(input) }
}
