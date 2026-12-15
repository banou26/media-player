import type { AccessMap } from './files'
import type { Media } from './library'

import { useEffect, useState } from 'react'

import { resolveFile } from './files'
import { natural } from './library'

export type Song = {
  title?: string
  artist?: string
  album?: string
  genre?: string
  track?: number
  duration?: number
}

export type Category = 'artist' | 'album' | 'genre'

/** Metadata is read locally on demand. The browser's audio element remains the playback source. */
export const readTags = async (file: File, withCover: boolean) => {
  const { parseBlob, selectCover } = await import('music-metadata')
  const { common, format } = await parseBlob(file, { skipCovers: !withCover, skipPostHeaders: true })
  const picture = withCover && selectCover(common.picture)
  const song: Song = {
    title: common.title, artist: common.artist ?? common.albumArtist, album: common.album,
    track: common.trackNumber, genre: common.genres?.[0], duration: format.duration,
  }
  const cover = picture && picture.data.length <= 8 * 1024 * 1024
    ? new Blob([new Uint8Array(picture.data)], { type: picture.format }) : undefined
  return { song, cover }
}

const tagCache = new WeakMap<Media, Song>()

/** Read a bounded batch at a time, only while browsing music. Never probe saved links in the background. */
export const useSongs = (media: Media[], access: AccessMap, active: boolean) => {
  const [songs, setSongs] = useState(() => new Map<Media, Song>())
  useEffect(() => {
    if (!active) return
    let stopped = false
    const read = async () => {
      const found = new Map<Media, Song>()
      for (const item of media) {
        if (stopped) return
        if (!item.audio || item.url || item.missing) continue
        const handle = access.get(item.folder ?? item.id)
        if (!handle) continue
        try {
          let tags = tagCache.get(item)
          if (!tags) {
            const { file } = await resolveFile(item, handle)
            if (stopped) return
            tags = (await readTags(file, false)).song
            tagCache.set(item, tags)
          }
          found.set(item, tags)
          if (!stopped && found.size % 32 === 0) setSongs(new Map(found))
        } catch {}
      }
      if (!stopped) setSongs(found)
    }
    void read()
    return () => { stopped = true }
  }, [media, access, active])
  return songs
}

export const musicGroups = (items: Media[], tags: Map<Media, Song>, category: Category) => {
  const map = new Map<string, Media[]>()
  for (const item of items) {
    const label = tags.get(item)?.[category] || 'Unknown ' + category
    const group = map.get(label)
    if (group) group.push(item)
    else map.set(label, [item])
  }
  return [...map.entries()].sort(([a], [b]) => natural(a, b))
}
