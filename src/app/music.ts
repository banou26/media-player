import type { Access, AccessMap } from './files'
import type { Media } from './library'

import { useEffect, useState } from 'react'

import { resolveFile } from './files'
import { natural } from './library'

export type Song = {
  title?: string
  artist?: string
  album?: string
  albumArtist?: string
  genre?: string
  disc?: number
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
    title: common.title, artist: common.artist ?? common.albumArtist, album: common.album, albumArtist: common.albumArtist,
    disc: common.discNumber, track: common.trackNumber, genre: common.genres?.[0], duration: format.duration,
  }
  const cover = picture && picture.data.length <= 8 * 1024 * 1024
    ? new Blob([new Uint8Array(picture.data)], { type: picture.format }) : undefined
  return { song, cover }
}

const tagCache = new WeakMap<Media, Song>()

/**
 * Read a bounded batch at a time, only while browsing music or searching. Never probe saved links in the background.
 * `opened` is the access to what is playing. It is a new one once a person has allowed the folder again.
 */
export const useSongs = (media: Media[], access: AccessMap, active: boolean, opened?: Access) => {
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
  }, [media, access, active, opened])
  return songs
}

/** `credit` tells apart albums that share a name. */
export type Group = { key: string, name: string, credit?: string, tracks: Media[] }

export const musicGroups = (items: Media[], tags: Map<Media, Song>, category: Category) => {
  const groups = new Map<string, Group>()
  const leads = new Map<string, string | undefined>()
  // Without an album artist, whoever opens the album in its folder stands for it, so a compilation stays whole.
  const creditOf = ({ folder, directory }: Media, { album, albumArtist, artist }: Song) => {
    if (albumArtist) return albumArtist
    const place = [folder, directory, album].join('/').normalize()
    if (!leads.has(place)) leads.set(place, artist)
    return leads.get(place)
  }
  for (const item of items) {
    const song = tags.get(item) ?? {}
    const name = song[category] || undefined
    const credit = name && category === 'album' ? creditOf(item, song) : undefined
    const key = [name, credit].join('\n').normalize()
    const group = groups.get(key) ?? { key, name: name ?? 'Unknown ' + category, credit, tracks: [] }
    group.tracks.push(item)
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) => natural(a.name, b.name) || natural(a.credit ?? '', b.credit ?? ''))
}

export const inAlbumOrder = (tracks: Media[], tags: Map<Media, Song>) => {
  const position = (item: Media) => {
    const { disc = 1, track = 0 } = tags.get(item) ?? {}
    return disc * 10_000 + track
  }
  return [...tracks].sort((a, b) => position(a) - position(b))
}
