import { subtitleLabelFromFilename } from '@banou/media-player'
import { describe, expect, it } from 'vite-plus/test'

import type { Media } from '../../src/app/library'
import type { Song } from '../../src/app/music'
import { importFiles, requestRead, scanFolder } from '../../src/app/files'
import {
  adopt, append, emptyLibrary, enqueue, isWatched, mergeMedia, move, ordered, playNext, removeMedia, resumable, searchable,
  selectThrough, shuffled, siblings, step, timeLabel, upNext,
} from '../../src/app/library'
import { inAlbumOrder, musicGroups } from '../../src/app/music'
import { formatPlaylist, parsePlaylist, readPlaylist } from '../../src/app/playlists'

const root = { name: 'Series', id: 'root', directories: ['A/', 'B/'] }
const episode = (directory: string, name: string): Media => ({
  id: root.id + '/' + directory + name, folder: root.id, name, directory, added: 1,
})

const file = (name: string) => new File(['clip'], name, { lastModified: 23 })
const first = episode('A/', 'Episode 1.mp4')
const second = episode('A/', 'Episode 2.mp4')
const third = episode('B/', 'Episode 1.mp4')

describe('library', () => {
  it('matches sidecars without mixing seasons or numbered sequels', async () => {
    const entries = ['A', 'B'].map(name => ({
      kind: 'directory', name, entries: () => [
        'Film.mp4', 'Film.mp4.crswap', 'Film.2.mkv', 'Film.2.en.srt', 'Film.en.forced.ass', 'Film 3.fr.ssa', 'Film.vtt',
        'readme', '.hidden.mp4', 'Sound.flac', 'Frame.jpg',
      ].map(childName => [childName, { kind: 'file', name: childName, getFile: () => { throw new Error('scan read a file') } }]),
    }))
    const folder = { name: 'Series', entries: () => entries.map(entry => [entry.name, entry]) } as unknown as FileSystemDirectoryHandle
    const { items } = await scanFolder(folder, 'root', new AbortController().signal, () => {})
    expect(items).toHaveLength(6)
    expect(new Set(items.map(item => item.id)).size).toBe(6)
    expect(items[0].subtitles).toEqual(['Film.en.forced.ass', 'Film.vtt'])
    expect(items[1].subtitles).toEqual(['Film.2.en.srt'])
    expect(items[2].audio).toBe(true)
    expect(items[3].id).toBe('root/B/Film.mp4')
    await expect(scanFolder(folder, 'root', AbortSignal.abort(), () => {})).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('finds subtitles one and two folders down, and lists only the folders that lead to media', async () => {
    type Tree = { [name: string]: Tree | null }
    const directory = (name: string, tree: Tree): unknown => ({
      kind: 'directory', name,
      entries: () => Object.entries(tree).map(([child, inner]) => [child, inner ? directory(child, inner) : { kind: 'file', name: child }]),
    })
    const root = directory('Media', {
      Film: { 'Film.2019.mkv': null, 'Theme.mp3': null, Subs: { '2_English.srt': null, '._2_English.srt': null } },
      Show: {
        'Show 1.mkv': null, 'Show 2.mkv': null,
        Subtitles: { 'Show 1.en.ass': null, 'Show 2': { 'French.srt': null }, 'Unrelated.srt': null },
      },
      Empty: { Deeper: { 'notes.txt': null } },
    }) as FileSystemDirectoryHandle
    const { folder, items } = await scanFolder(root, 'root', new AbortController().signal, () => {})
    expect(folder.directories).toEqual(['Film/', 'Show/'])
    expect(Object.fromEntries(items.map(item => [item.name, item.subtitles]))).toEqual({
      'Film.2019.mkv': ['Subs/2_English.srt'], 'Theme.mp3': undefined,
      'Show 1.mkv': ['Subtitles/Show 1.en.ass'], 'Show 2.mkv': ['Subtitles/Show 2/French.srt'],
    })
  })

  it('passes over a directory that cannot be read, but not the chosen one, and still stops when told to', async () => {
    const directory = (name: string, list: () => { name: string }[]) => ({
      kind: 'directory', name,
      entries: () => list().map(child => [child.name, child]),
    }) as unknown as FileSystemDirectoryHandle
    const closed = (name: string) => directory(name, () => { throw new DOMException('Not yours', 'NotAllowedError') })
    const film = { kind: 'file', name: 'Film.mkv' }
    const controller = new AbortController()
    const scan = (...children: { name: string }[]) => scanFolder(directory('Drive', () => children), 'root', controller.signal, () => {})
    const { folder, items } = await scan(closed('lost+found'), closed('Subs'), directory('A', () => [closed('B'), film]), film)
    expect(items.map(item => item.id)).toEqual(['root/Film.mkv', 'root/A/Film.mkv'])
    expect(folder.directories).toEqual(['A/'])
    await expect(scanFolder(closed('Drive'), 'root', controller.signal, () => {})).rejects.toMatchObject({ name: 'NotAllowedError' })
    await expect(scan(directory('A', () => { controller.abort(); return [film] }))).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('pairs explicit subtitles on a single open and never queues them as videos', async () => {
    const result = await importFiles([file('cap.es.srt'), file('one.mkv'), file('notes.txt')])
    expect(result.items.map(item => item.name)).toEqual(['one.mkv'])
    expect(result.items[0].subtitles).toEqual(['cap.es.srt'])
    expect(result.skipped).toBe(1)
    const pair = await importFiles([file('1.mkv'), file('2.mkv'), file('2.en.vtt')])
    expect(pair.items.map(item => item.subtitles)).toEqual([undefined, ['2.en.vtt']])
  })

  it('steps over a note after the language, both to find the film and to read the language', async () => {
    const names = ['sdh', 'cc', 'forced', 'default', 'signs', 'hi'].map(note => `Film.en.${note}.srt`)
    const { items } = await importFiles([file('Film.mkv'), file('Other.mkv'), ...names.map(file)])
    expect(items.map(item => item.subtitles)).toEqual([names, undefined])
    expect(names.map(name => subtitleLabelFromFilename(name).language)).toEqual(names.map(() => 'en'))
  })

  it('finds the film however the name of a subtitle says its language', async () => {
    const names = [
      ...['fr', 'es-419', 'French', 'Español', 'Brazilian Portuguese', 'Spanish (Latin America)', 'German.forced'].map(language => `Film.2019.${language}.srt`),
      'Film.2019 [Italian].srt', 'Film.2019 - Dutch.srt',
    ]
    const { items } = await importFiles([file('Film.2019.mkv'), file('Other.mkv'), ...names.map(file), file('Film.2019.Part.srt')])
    expect(items.map(item => item.subtitles)).toEqual([names, undefined])
  })

  it('requests only read access and reports denial', async () => {
    const handle = { requestPermission: ({ mode }: { mode: string }) => {
      expect(mode).toBe('read')
      return Promise.resolve('denied')
    } } as unknown as FileSystemDirectoryHandle
    await expect(requestRead(handle)).rejects.toMatchObject({ name: 'NotAllowedError' })
  })

  it('asks for access only when the browser does not already give it', async () => {
    let asked = 0
    const handle = (state: string) => ({
      queryPermission: () => Promise.resolve(state), requestPermission: () => { asked++; return Promise.resolve('granted') },
    }) as unknown as FileSystemDirectoryHandle
    expect(await requestRead(handle('granted'))).toBe(false)
    expect(asked).toBe(0)
    expect(await requestRead(handle('prompt'))).toBe(true)
    expect(asked).toBe(1)
  })

  it('takes names for the same however their accents are stored', async () => {
    const [one, two] = ['NFC', 'NFD'].map(form => 'Amélie'.normalize(form))
    const films = [episode('A/', one + ' 1.mkv'), episode('A/', two + ' 2.mkv')]
    expect(parsePlaylist(two + ' 1.mkv\n' + one + ' 2.mkv', films, [root]).ids).toEqual(films.map(item => item.id))
    expect(upNext(films, { [films[0].id]: { played: 1, duration: 60, time: 60, finished: true } })).toEqual([films[1]])
    const { items } = await importFiles([...films.map(film => film.name), two + ' 1.srt', one + ' 2.srt'].map(file))
    expect(items.map(item => item.subtitles)).toEqual([[two + ' 1.srt'], [one + ' 2.srt']])
  })

  it.each([
    ['ÉTÉ', 'ete'], ['Ёлки', 'елки'], ['Άνοιξη', 'ανοιξη'], ['İstanbul', 'istanbul'], ['が', 'か\u3099'], ['Straße', 'straße'],
    ['IŞIK', 'isik'], ['ışık', 'isik'], ['ΟΔΥΣΣΕΥΣ', 'οδυσσευσ'], ['Đừng Đốt', 'dung dot'], ['Łódź', 'lodz'], ['Smørrebrød', 'smorrebrod'],
    ['ＮＨＫ 第１回', 'nhk 第1回'], ['ｶﾞ', 'カ\u3099'],
  ])('searches %s as %s', (text, plain) => {
    for (const form of ['NFC', 'NFD']) expect(searchable(text.normalize(form))).toBe(plain)
  })

  it('keeps missing slots through refresh, restores them in place and forgets references on removal', () => {
    const ids = [first.id, second.id, third.id]
    const library = mergeMedia({
      ...emptyLibrary(), favorites: ids, queue: ids, playlists: [{ id: 'list', name: 'List', ids }],
    }, [first, second, third], root)
    const gone = mergeMedia(library, [first, third], root)
    expect(gone.media.map(item => item.missing)).toEqual([undefined, true, undefined])
    expect(gone.playlists[0].ids).toEqual(ids)
    const back = mergeMedia(gone, [{ ...second, added: 2 }, first, third], root)
    expect(back).toEqual(library)
    const removed = removeMedia(back, new Set([first.id, third.id]))
    expect(removed.media).toEqual([second])
    expect(removed.favorites).toEqual([second.id])
    expect(removed.playlists[0].ids).toEqual([second.id])
    expect(removed.queue).toEqual([second.id])
  })

  it('returns the same library from a refresh that finds nothing new, so nothing is saved or redrawn', () => {
    const library = mergeMedia(emptyLibrary(), [first, second], root)
    expect(mergeMedia(library, [{ ...first, added: 9 }, { ...second, added: 9 }], { ...root })).toBe(library)
    const gone = mergeMedia(library, [first], root)
    expect(gone.media[0]).toBe(library.media[0])
    expect(mergeMedia(gone, [first], root)).toBe(gone)
  })

  it('knows a file again when the accents in its path come to be stored another way', () => {
    const loose = { id: 'loose', name: 'Clip.mkv', added: 1 }
    const [one, two] = ['NFC', 'NFD'].map(form => episode('Été/'.normalize(form), 'Amélie.mkv'.normalize(form)))
    const moved = mergeMedia(mergeMedia({ ...emptyLibrary(), media: [loose] }, [two], root), [one], root)
    expect(moved.media).toEqual([loose, { ...one, id: two.id }])
    expect(mergeMedia(moved, [one], root)).toBe(moved)
    // side by side in one folder they are two files
    const both = mergeMedia(moved, [one, two], root)
    expect(both.media).toEqual([loose, two, one])
    expect(mergeMedia(both, [one], root).media).toEqual([loose, { ...two, missing: true }, one])
    // files opened by themselves play under the id they come with
    expect(mergeMedia(mergeMedia(emptyLibrary(), [two]), [one]).media).toEqual([two, one])
  })

  it('keeps the moments saved in a file through a refresh, a time without it and its return, and drops them with it', () => {
    const bookmarks = [{ time: 21, title: 'Fog' }]
    const library = mergeMedia(emptyLibrary(), [{ ...first, bookmarks }, second], root)
    expect(mergeMedia(library, [first, second], root)).toBe(library)
    const gone = mergeMedia(library, [second], root)
    expect(gone.media[0]).toEqual({ ...first, bookmarks, missing: true })
    expect(mergeMedia(gone, [first, second], root)).toEqual(library)
    expect(removeMedia(library, new Set([first.id])).media).toEqual([second])
  })

  it('takes another tab\'s library without losing this tab\'s queue or temporary links', () => {
    const link: Media = { id: 'link', name: 'Clip', added: 1, url: 'https://media.example/clip?once=1', temporary: true }
    const list = (id: string, name: string, ...items: Media[]) => ({ id, name, ids: items.map(item => item.id) })
    const own = {
      ...emptyLibrary(), media: [first, second, link], queue: [second.id, link.id, first.id],
      favorites: [link.id], playlists: [list('a', 'Old', first, second, link)],
    }
    const saved = {
      ...emptyLibrary(), media: [second, third], queue: [third.id],
      favorites: [third.id], playlists: [list('a', 'New', second, third), list('b', 'Other', second)],
    }
    expect(adopt(own, saved)).toEqual({
      ...saved, media: [second, third, link], queue: [second.id, link.id],
      favorites: [link.id, third.id], playlists: [list('a', 'New', second, link, third), list('b', 'Other', second)],
    })
  })

  it('uses episode order for unplayed items and respects watch state', () => {
    const ten = episode('A/', 'Episode 10.mp4')
    const media = [ten, second, first]
    const history = { [second.id]: { played: 300, duration: 60, time: 60, finished: true } }
    expect(ordered(media, 'name', history)).toEqual([first, second, ten])
    expect(ordered(media, 'watched', history)).toEqual([second, first, ten])
    expect(ordered(media, 'unwatched', history)).toEqual([first, ten, second])
    expect(media[0]).toBe(ten)
  })
})

describe('continue playing', () => {
  const seen = (played: number, finished = true, time = 40) => ({ played, time, duration: 60, finished })
  const names = (media: Media[]) => media.map(item => item.name)
  const show = ['Show - 08.mkv', 'Show - 09 - Storm.mkv', 'Show - 10 - Calm.mkv'].map(name => episode('A/', name))
  const film = episode('B/', 'Arrival.mkv')
  const other = episode('B/', 'Brazil.mkv')

  it('offers the next episode after a finished one, and never a different film from the same folder', () => {
    const media = [...show, film, other]
    expect(names(upNext(media, { [show[0].id]: seen(1), [show[1].id]: seen(2) }))).toEqual(['Show - 10 - Calm.mkv'])
    expect(upNext(media, { [show[2].id]: seen(3) })).toEqual([])
    expect(upNext(media, { [film.id]: seen(4) })).toEqual([])
    expect(names(upNext(media, { [show[0].id]: seen(5), [film.id]: seen(6, false) }))).toEqual(['Arrival.mkv', 'Show - 09 - Storm.mkv'])
    expect(names(upNext(media, { [show[0].id]: seen(1), [show[1].id]: seen(2, false) }))).toEqual(['Show - 09 - Storm.mkv'])
    expect(names(upNext(media, { [show[0].id]: seen(1), [show[1].id]: seen(2, false, 1) }))).toEqual(['Show - 09 - Storm.mkv'])
  })

  it('looks for the next episode in the folder of the show alone, past one that is missing', () => {
    const numbered = (directory: string, count: number) => Array.from({ length: count }, (_, index) => episode(directory, 'Episode ' + (index + 1) + '.mkv'))
    const [long, short, songs] = [numbered('Long/', 4), numbered('Short/', 1), numbered('Songs/', 2).map(item => ({ ...item, audio: true }))]
    const media = [...songs, ...long.toReversed().map(item => item === long[1] ? { ...item, missing: true } : item), ...short]
    expect(upNext(media, { [long[0].id]: seen(1), [short[0].id]: seen(2), [songs[0].id]: seen(3) })).toEqual([long[2]])
  })

  it('queues the rest of the same folder, or the files opened together', () => {
    expect(names(siblings([other, show[2], film, show[0], show[1]], show[1]))).toEqual(names(show))
    const loose = (name: string, added: number): Media => ({ id: name, name, added })
    const media = [loose('b.mkv', 1), loose('a.mkv', 1), loose('c.mkv', 2)]
    expect(names(siblings(media, media[0]))).toEqual(['a.mkv', 'b.mkv'])
    const link: Media = { ...loose('Live', 1), url: 'https://media.example/live.m3u8' }
    expect(siblings([...media, link], link)).toEqual([link])
  })

  it('takes a video for watched in the credits, and a song or a recording at its end alone', () => {
    const minutes = (length: number, left: number, audio = false) => isWatched({ ...film, audio }, (length - left) * 60, length * 60)
    expect([minutes(24, 3), minutes(24, 2), minutes(120, 6), minutes(120, 5)]).toEqual([false, true, false, true])
    expect(minutes(120, 1, true)).toBe(false)
  })

  it('resumes videos and long recordings, and starts songs over', () => {
    const song: Media = { ...first, audio: true }
    expect(resumable(first, seen(1, false))).toBe(true)
    expect(resumable(first, seen(1))).toBe(false)
    expect(resumable(song, seen(1, false))).toBe(false)
    expect(resumable(song, { ...seen(1, false), duration: 3600 })).toBe(true)
  })
})

describe('music', () => {
  const track = (id: string, directory: string, song: Song): [Media, Song] => [{ ...episode(directory, id), audio: true }, song]

  it('keeps albums that share a name apart, compilations together and discs in order', () => {
    const tags = new Map([
      track('1', 'Nadia/CD2/', { album: 'Greatest Hits', artist: 'Nadia', disc: 2, track: 1 }),
      track('2', 'Nadia/CD1/', { album: 'Greatest Hits', artist: 'Nadia', disc: 1, track: 2 }),
      track('3', 'Nadia/CD1/', { album: 'Greatest Hits', artist: 'Nadia feat. Omar', disc: 1, track: 1 }),
      track('4', 'Oslo/', { album: 'Greatest Hits', artist: 'Oslo Trio', track: 1 }),
      track('5', 'Mixes/', { album: 'Summer', artist: 'One', albumArtist: 'Various' }),
      track('6', 'More/', { album: 'Summer', artist: 'Two', albumArtist: 'Various' }),
      track('7', 'Loose/', {}),
      track('8', 'Paris/', { album: 'Été'.normalize('NFC'), artist: 'One' }),
      track('9', 'Paris/', { album: 'Été'.normalize('NFD'), artist: 'Two' }),
    ])
    const groups = musicGroups([...tags.keys()], tags, 'album')
    expect(groups.map(({ name, credit, tracks }) => [name, credit, tracks.length])).toEqual([
      ['Été', 'One', 2], ['Greatest Hits', 'Nadia', 3], ['Greatest Hits', 'Oslo Trio', 1], ['Summer', 'Various', 2], ['Unknown album', undefined, 1],
    ])
    expect(inAlbumOrder(groups[1].tracks, tags).map(item => item.name)).toEqual(['3', '2', '1'])
    expect(musicGroups([...tags.keys()], tags, 'artist').map(({ name }) => name)).toContain('Nadia')
  })
})

it('writes how long a film is, to the whole second it is meant to last', () => {
  expect([59.999999, 59.99, 3661.5].map(timeLabel)).toEqual(['01:00', '00:59', '1:01:01'])
})

describe('selection', () => {
  it('extends in the order shown from the last item picked, in either direction', () => {
    const shown = ['a', 'b', 'c', 'd', 'e']
    expect(selectThrough(shown, ['b'], 'd')).toEqual(['b', 'c', 'd'])
    expect(selectThrough(shown, ['d'], 'b').toSorted()).toEqual(['b', 'c', 'd'])
    expect(selectThrough(shown, ['a', 'e'], 'd')).toEqual(['a', 'e', 'd'])
    expect(selectThrough(shown, [], 'c')).toEqual(['c'])
  })
})

describe('queue', () => {
  const ids = ['a', 'b', 'c', 'd']
  it('moves a selection after the active item, deduplicates and leaves saved order alone', () => {
    expect(playNext(ids, 'b', ['a', 'd', 'b', 'd'])).toEqual(['b', 'a', 'd', 'c'])
    expect(playNext(ids, undefined, ['d'])).toEqual(['d', 'a', 'b', 'c'])
    expect(append(ids, ['a', 'e', 'e'])).toEqual([...ids, 'e'])
    expect(move(ids, 3, 0)).toEqual(['d', 'a', 'b', 'c'])
    expect(move(ids, 0, 3)).toEqual(['b', 'c', 'd', 'a'])
    expect(move(ids, 0, -1)).toBe(ids)
    const mixed = shuffled(ids, 'b')
    expect(mixed[0]).toBe('b')
    expect(mixed.toSorted()).toEqual(ids)
    expect(ids).toEqual(['a', 'b', 'c', 'd'])
  })
  it('brings back what has had its turn, and leaves the current entry and what is still to come in place', () => {
    expect(enqueue(ids, 'c', ['d', 'a', 'c', 'e'])).toEqual(['b', 'c', 'd', 'a', 'e'])
    expect(enqueue(ids, undefined, ['a', 'e'])).toEqual([...ids, 'e'])
  })
  it('wraps only on repeat all and never invents a next item', () => {
    expect(step(ids, 'd', 1, 'off')).toBeUndefined()
    expect(step(ids, 'a', -1, 'one')).toBeUndefined()
    expect(step(ids, 'a', -1, 'all')).toBe('d')
    expect(step(ids, 'd', 1, 'all')).toBe('a')
    expect(step([], 'd', 1, 'all')).toBeUndefined()
  })
})

describe('portable playlists', () => {
  it('round-trips relative paths without guessing duplicate names', () => {
    const list = [first, third, second]
    const body = formatPlaylist(list, [root])
    expect(body).toContain('./Series/B/Episode 1.mp4')
    expect(parsePlaylist(body, list, [root]).ids).toEqual(list.map(item => item.id))
    expect(parsePlaylist('Episode 1.mp4\r\nA\\Episode 2.mp4\r\n/home/me/Episode 1.mp4', list, [root])).toMatchObject({ missing: 2, ids: [second.id] })
  })

  it.for([
    ['a path on Windows', 'C:\\Users\\me\\Series\\A\\Two words.mp4'],
    ['a path on Linux or a Mac', '/home/me/Series/A/Two words.mp4'],
    ['an address', 'file:///home/me/Series/A/Two%20words.mp4'],
    ['percent encoded text', 'A/Two%20words.mp4'],
    ['a path from the folder of the list', '../Series/A/Two words.mp4'],
    ['a path under another name', '/mnt/Shows/A/Two words.mp4'],
    ['a list with the line ends of old Macs', '#EXTM3U\r#EXTINF:200,Two words\rA/Two words.mp4'],
  ])('finds a file by %s', ([, body]) => {
    const list = [episode('A/', 'Two words.mp4'), episode('B/', 'Two words.mp4')]
    expect(parsePlaylist(body, list, [root])).toMatchObject({ missing: 0, ids: [list[0].id] })
  })

  it('takes a whole path for its file, even if that path exists again deeper in the folder', () => {
    const other = { ...root, name: 'Other', id: 'other' }
    const list = [
      first, episode('Backup/Series/A/', first.name), { id: 'loose', name: first.name, added: 1 }, second, { ...second, id: 'copy', folder: other.id },
    ]
    const find = (line: string) => parsePlaylist(line, list, [root, other]).ids
    for (const line of ['A/Episode 1.mp4', './A/Episode 1.mp4', 'Series/A/Episode 1.mp4']) expect(find(line), line).toEqual([first.id])
    for (const line of ['Episode 1.mp4', 'A/Episode 2.mp4', '/home/me/Shows/A/Episode 1.mp4']) expect(find(line), line).toEqual([])
  })

  it('reads its own lists back exactly', () => {
    const list = ['100%.mp4', '50%25.mp4', '50%.mp4', 'AC\\DC.mp4', '#1.mp4'].map(name => episode('A/', name))
      .concat({ id: 'loose', name: first.name, added: 1 }, first, third)
    expect(parsePlaylist(formatPlaylist(list, [root]), list, [root])).toMatchObject({ missing: 0, ids: list.map(item => item.id) })
  })

  it('names a link by what follows the first comma outside quotes, or else by its address', () => {
    const { added } = parsePlaylist([
      '#EXTINF:60', 'https://media.example/film.mp4', '#EXTINF:-1 group-title="Movies, Series",One, "two"', '#EXTGRP:Movies', 'https://media.example/2.mp4',
    ].join('\n'), [], [])
    expect(added.map(item => item.name)).toEqual(['film.mp4', 'One, "two"'])
  })

  it('reads a list saved as UTF-16', async () => {
    const list = new File([Uint8Array.of(0xff, 0xfe, 0xe9, 0x00, 0x2e, 0x00, 0x6d, 0x00)], 'Été.m3u')
    expect(await readPlaylist(list)).toEqual({ name: 'Été', text: 'é.m', base: undefined })
  })

  it('resolves relative links against the playlist, excludes temporary URLs from export and never queues HLS segments', () => {
    const list = parsePlaylist('#EXTM3U\n#EXTINF:-1,One\na.mp4\nsong.mp3?temp=1\nfile:///not-in-library',
      [], [], 'https://media.example/dir/list.m3u')
    expect(list.missing).toBe(1)
    expect(list.added[0]).toMatchObject({ name: 'One', url: 'https://media.example/dir/a.mp4' })
    expect(list.added[1]).toMatchObject({ audio: true, temporary: true })
    expect(formatPlaylist(list.added, [])).not.toContain('temp')
    expect(() => parsePlaylist('#EXTM3U\n#EXT-X-VERSION:3\nclip.ts', [], [])).toThrow()
  })
})
