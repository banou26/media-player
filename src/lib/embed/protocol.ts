import type { MediaPlayerLocalOptions } from '../react/video-player'

/** What FKN matches an app and a player by. A change that an older side could not follow takes the next number. */
export const PLAYER_PROTOCOL = 'fkn-video-player@1'
export const PLAYER_PACKAGE = 'npm:@banou/media-player'
export const PLAYER_WIDGET = 'player'

/**
 * The options of `MediaPlayer` that cross to a player in a frame of its own. It has its own copy of every file it needs,
 * and the viewer's settings, which win over the app's.
 */
export const EMBEDDED_OPTIONS = [
  'read', 'size', 'readsDownload', 'downloadedRanges', 'thumbnailRead', 'thumbnailsEnabled', 'onSeek', 'onPlaybackError',
  'title', 'autoplay', 'chapters', 'bookmarks', 'onBookmarksChange', 'controls', 'language', 'originalLanguage', 'fullscreen',
  'externalSubtitles', 'externalSubtitleSelection', 'onExternalSubtitleDrop', 'browseSubtitles',
  'episodeNavigation', 'sourceSwitch', 'autoplayNext', 'onAutoplayNextChange', 'sleepTimer', 'onSleepTimerChange',
  'preferredAudioLanguage', 'preferredSubtitleLanguage', 'alwaysShowSubtitles', 'normalizeVolume', 'ambientMode',
] as const satisfies readonly (keyof MediaPlayerLocalOptions)[]

/** A preview picture of the seek bar. As the picture itself, since a `blob:` url only opens on the page that made it. */
export type EmbeddedThumbnail = { blob: Blob, startTime: number, endTime: number }

export type EmbeddedOptions = Partial<Pick<MediaPlayerLocalOptions, (typeof EMBEDDED_OPTIONS)[number]>> & {
  /** The whole file, when the app has it, in place of `read` and `size`. */
  blob?: Blob
  thumbnails?: readonly EmbeddedThumbnail[]
  /** Where to start, in seconds. */
  startAt?: number
  /** Whether this is an anime, for the picture settings that ask. */
  anime?: boolean
}

/** The name of every option above. The player takes no other, since whoever frames it may send anything. */
export const OPTION_NAMES = [...EMBEDDED_OPTIONS, 'blob', 'thumbnails', 'startAt', 'anime'] as const satisfies readonly (keyof EmbeddedOptions)[]

/** One option as it crosses: its name, its value without the functions in it, and where in it those were. */
export type WireOption = [name: string, value: unknown, functions: string[]]

/** What the app calls in the player. */
export type EmbeddedPlayerApi = {
  /** Sets options of video number `video`. Another number is another video, which starts from none. */
  show: (video: number, options: WireOption[]) => void
}

/** A key pressed in the player that it has no use for. */
export type EmbeddedKey = Pick<KeyboardEventInit, 'key' | 'code' | 'repeat' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>

/** What the player calls in the app. */
export type EmbeddingApp = {
  /** Calls the function at `path` in the app's options of `video`, such as `episodeNavigation.next.request`. */
  call: (video: number, path: string, args: unknown[]) => Promise<unknown>
  key: (key: EmbeddedKey) => void
}

const isPlain = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))

/** `value` without its functions, whose paths under `path` are added to `functions`. */
const strip = (value: unknown, path: string, functions: string[]): unknown => {
  if (typeof value === 'function') {
    functions.push(path)
    return undefined
  }
  if (Array.isArray(value)) return value.map((entry, index) => strip(entry, `${path}.${index}`, functions))
  if (!isPlain(value)) return value
  return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, strip(entry, `${path}.${name}`, functions)]))
}

export const pack = (name: string, value: unknown): WireOption => {
  const functions: string[] = []
  return [name, strip(value, name, functions), functions]
}

/** What is at `path`, through own properties alone: the other side of the frame may be anyone's page. */
export const valueAt = (root: unknown, path: string) => path.split('.').reduce<unknown>(
  (value, name) => value && typeof value === 'object' && Object.hasOwn(value, name) ? (value as Record<string, unknown>)[name] : undefined, root)

/** The object that holds what is at `path`, and its name there. */
export const placeOf = (root: unknown, path: string) => {
  const end = path.lastIndexOf('.')
  return { owner: end === -1 ? root : valueAt(root, path.slice(0, end)), last: path.slice(end + 1) }
}

/** The option as the player takes it, with a function in each place one was, which calls the app's. */
export const unpack = ([name, value, functions]: WireOption, call: (path: string, args: unknown[]) => Promise<unknown>): unknown => {
  // Cloned, which refuses symbols: with the one React marks its elements by, an app could draw in the player's page.
  const root: Record<string, unknown> = { [name]: structuredClone(value) }
  for (const path of functions) {
    const { owner, last } = placeOf(root, path)
    if (!isPlain(owner) && !Array.isArray(owner)) continue
    const value = (...args: unknown[]) => {
      const answer = call(path, args)
      // for all but `read` and `load` nobody waits, and the app may have gone on to another video
      answer.catch(() => {})
      return answer
    }
    Object.defineProperty(owner, last, { value, configurable: true, enumerable: true, writable: true })
  }
  return root[name]
}

/** Whether two values cross the same, so an option written inline is not sent on every render. A picture is its own identity. */
const pictures = new WeakMap<object, number>()
let pictureCount = 0
export const keyOf = (option: WireOption) => JSON.stringify(option, (_, value) => {
  if (value === undefined) return '#'
  if (!value || typeof value !== 'object' || Array.isArray(value) || isPlain(value)) return value
  if (!pictures.has(value)) pictures.set(value, ++pictureCount)
  return '#' + pictures.get(value)
})
