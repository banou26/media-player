import type { ExternalSubtitleFormat } from '../engine'
import type { SubtitleFontPreset } from '../engine/subtitle-format'
import type { ExternalSubtitleTrack } from '../react/video-player'

import { hasLines, toAssSubtitles } from '../engine/subtitle-convert'
import { SUBTITLE_FONT_PRESETS } from '../engine/subtitle-format'
import { languageOf, languageTag } from '../language'
import { decodeText } from './decode-text'

export const EXT_SUBTITLE_PREFIX = 'ext:'

export type ExternalSubtitleMeta = {
  id: string
  language: string
  label: string
  format: ExternalSubtitleFormat
}

/** Normalized subtitle position inside the safe overlay stage, with each axis in `[0, 1]`. */
export type SubtitlePosition = {
  x: number
  y: number
}

/** User-adjustable subtitle presentation and timing settings. */
export type SubtitleSettings = {
  /** Offset in seconds added to cue timings (positive delays subtitles). */
  offset: number
  /** Render ASS/SSA subtitles as plain draggable text instead of libass graphics. */
  simpleMode: boolean
  /** Relative font size multiplier for simple/external text cues. */
  fontScale: number
  /** Background box opacity in `[0, 1]` for simple/external text cues. */
  backgroundOpacity: number
  /** Normalized overlay anchor in `[0, 1]`, or `null` for default bottom-center. */
  position: SubtitlePosition | null
  /** Maximum ASS/libass render height in pixels (`0` for uncapped/auto). */
  renderHeight: number
  /** Optional dialogue font-family override preset (`'none'` keeps the track's own fonts). */
  fontPreset: SubtitleFontPreset
}

export const SUBTITLE_RENDER_HEIGHTS = [0, 480, 720, 1080] as const

export const DEFAULT_SUBTITLE_SETTINGS: SubtitleSettings = {
  offset: 0,
  simpleMode: false,
  fontScale: 1,
  backgroundOpacity: 0.75,
  position: null,
  renderHeight: 0,
  fontPreset: 'none',
}

const SUBTITLE_EXTENSIONS: Readonly<Record<string, ExternalSubtitleFormat>> = {
  srt: 'srt',
  vtt: 'vtt',
  ass: 'ass',
  ssa: 'ass',
  sup: 'sup',
}

const SUBTITLE_MIME_TYPES = new Set([
  'text/vtt',
  'application/x-subrip',
  'application/subrip',
  'text/srt',
  'text/x-ssa',
  'text/x-ass',
  'text/ass',
])

export const MAX_EXTERNAL_SUBTITLE_TRACKS = 64
export const MAX_EXTERNAL_SUBTITLE_BYTES = 5 * 1024 * 1024
export const MAX_EXTERNAL_SUP_BYTES = 64 * 1024 * 1024
export const MAX_DROPPED_SUBTITLE_FILES = 32
export const REMOTE_SUBTITLE_LOAD_TIMEOUT_MS = 15_000

const FANSUB_LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  chs: 'zh-Hans',
  cht: 'zh-Hant',
  sc: 'zh-Hans',
  tc: 'zh-Hant',
  'zh-cn': 'zh-Hans',
  'zh-sg': 'zh-Hans',
  'zh-tw': 'zh-Hant',
  'zh-hk': 'zh-Hant',
}

// Tags Intl knows that do not identify a spoken/written subtitle language in a filename suffix.
const NOT_FILENAME_LANGUAGES = new Set(['und', 'zxx', 'mul', 'mis', 'sdh'])

const languageDisplay = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' })

const normalizeLanguageToken = (raw: string): string | undefined => {
  const token = raw.toLowerCase().replace('_', '-')
  if (token in FANSUB_LANGUAGE_ALIASES) return FANSUB_LANGUAGE_ALIASES[token]
  if (NOT_FILENAME_LANGUAGES.has(token)) return undefined
  try {
    const canonical = Intl.getCanonicalLocales(token)[0]
    if (!canonical) return undefined
    const locale = new Intl.Locale(canonical)
    if (NOT_FILENAME_LANGUAGES.has(locale.language) || !languageDisplay.of(locale.language)) return undefined
    return canonical
  } catch {
    return undefined
  }
}

let droppedCounter = 0

export const toExternalTrackId = (id: string) => `${EXT_SUBTITLE_PREFIX}${id}`

export const isExternalTrackId = (id: string | number | undefined): id is string =>
  typeof id === 'string' && id.startsWith(EXT_SUBTITLE_PREFIX)

export const rawExternalTrackId = (storeId: string) => storeId.slice(EXT_SUBTITLE_PREFIX.length)

export const externalTrackLabel = (track: Pick<ExternalSubtitleMeta, 'id' | 'language' | 'label'>) =>
  track.label.trim() || track.language || track.id

/** Clamps a subtitle offset in seconds to `[-300, 300]` rounded to 0.01s precision. */
export const clampSubtitleOffset = (seconds: number): number => {
  if (!Number.isFinite(seconds)) return 0
  const clamped = Math.max(-300, Math.min(300, Math.round(seconds * 100) / 100))
  return Object.is(clamped, -0) ? 0 : clamped
}

/** Clamps a subtitle font scale factor to `[0.5, 2.0]` in 0.05 increments. */
export const clampSubtitleFontScale = (scale: number): number => {
  if (!Number.isFinite(scale)) return 1
  return Math.max(0.5, Math.min(2, Math.round(scale * 20) / 20))
}

/** Clamps a subtitle background opacity to `[0, 1]` in 0.05 increments. */
export const clampSubtitleBackgroundOpacity = (opacity: number): number => {
  if (!Number.isFinite(opacity)) return DEFAULT_SUBTITLE_SETTINGS.backgroundOpacity
  const clamped = Math.max(0, Math.min(1, Math.round(opacity * 20) / 20))
  return Object.is(clamped, -0) ? 0 : clamped
}

/** Clamps normalized overlay coordinates onto `[0, 1]`. */
export const clampSubtitlePosition = ({ x, y }: SubtitlePosition): SubtitlePosition => ({
  x: Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0.5,
  y: Number.isFinite(y) ? Math.max(0, Math.min(1, y)) : 1,
})

/** Normalizes a subtitle render height cap to `0` (auto), `480`, `720`, or `1080`. */
export const clampSubtitleRenderHeight = (height: number): number => {
  if (!Number.isFinite(height) || height <= 0) return 0
  if (height <= 480) return 480
  if (height <= 720) return 720
  return 1080
}

/** Normalizes a dialogue font override preset to a supported value or `'none'`. */
export const normalizeSubtitleFontPreset = (value: unknown): SubtitleFontPreset =>
  typeof value === 'string' && (SUBTITLE_FONT_PRESETS as readonly string[]).includes(value)
    ? value as SubtitleFontPreset
    : 'none'

/** Detects the external subtitle container format from a filename extension, or `null` if unsupported. */
export const detectSubtitleFormat = (filename: string): ExternalSubtitleFormat | null => {
  const match = /\.([^.]+)$/.exec(filename.trim().toLowerCase())
  return match ? (SUBTITLE_EXTENSIONS[match[1]!] ?? null) : null
}

/** Returns `true` when `file` has a supported subtitle extension (`.srt`, `.vtt`, `.ass`, `.ssa`, `.sup`) or MIME type. */
export const isSubtitleFile = (file: Pick<File, 'name' | 'type'>): boolean => {
  if (detectSubtitleFormat(file.name) !== null) return true
  const mime = file.type.trim().toLowerCase()
  return mime !== '' && SUBTITLE_MIME_TYPES.has(mime)
}

/** A note on the track that ends a subtitle's file name, after its language if it names one: `Film.en.sdh`. */
export const SUBTITLE_NOTE = /[._ [(-]+(?:sdh|cc|forced|default|signs)[\])]?$/i

const languageInName = (stem: string): string | undefined => {
  if (SUBTITLE_NOTE.test(stem)) return languageInName(stem.replace(SUBTITLE_NOTE, ''))
  // for the hearing impaired after a language, and Hindi on its own
  const noted = /^(.+?)[._ [(-]+hi[\])]?$/i.exec(stem)?.[1]
  const code = /(?:^|[._[(])([a-z]{2,3}(?:[-_](?:[a-z]{2,4}|\d{3}))?)[\])]?$/i.exec(stem)?.[1]
  const name = /(?:^|[._[(])([^._[(]+?)[\])]?$/.exec(stem)?.[1]
  return (noted && languageInName(noted)) ?? (code && normalizeLanguageToken(code)) ?? languageTag(languageOf({ title: name }))
}

/**
 * Infers a readable menu label and BCP 47 language hint from a dropped subtitle filename. A language, by its code or its
 * name, counts after a dot, an underscore or a bracket, or as the whole name, since a film's own name can end in a word
 * that is one (`Iron Man`, `Johnny English`).
 */
export const subtitleLabelFromFilename = (filename: string): { label: string, language: string } => {
  const trimmed = filename.trim()
  const stem = trimmed.replace(/\.(?:srt|vtt|ass|ssa|sup)$/i, '').trim() || trimmed || 'Subtitles'
  return { label: stem, language: languageInName(stem) ?? 'und' }
}

/**
 * Reads up to `MAX_DROPPED_SUBTITLE_FILES` supported subtitle files within `MAX_EXTERNAL_SUBTITLE_BYTES`. A file without
 * a line to show is left out.
 */
export const readDroppedSubtitleFiles = async (
  files: Iterable<File>,
  idPrefix = 'drop',
): Promise<ExternalSubtitleTrack[]> => {
  const matched = Array.from(files)
    .filter((file) => {
      if (!isSubtitleFile(file)) return false
      const max = detectSubtitleFormat(file.name) === 'sup' ? MAX_EXTERNAL_SUP_BYTES : MAX_EXTERNAL_SUBTITLE_BYTES
      return file.size <= max
    })
    .slice(0, MAX_DROPPED_SUBTITLE_FILES)
  const loaded = await Promise.all(matched.map(async (file): Promise<ExternalSubtitleTrack | null> => {
    const format = detectSubtitleFormat(file.name) ?? 'srt'
    const { label, language } = subtitleLabelFromFilename(file.name)
    if (format === 'sup') {
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (bytes.byteLength < 13 || bytes.byteLength > MAX_EXTERNAL_SUP_BYTES) return null
      const seq = ++droppedCounter
      return {
        id: `${idPrefix}:${seq}:${file.name}`,
        language,
        label,
        format: 'sup',
        bytes,
      }
    }
    const content = decodeText(await file.arrayBuffer(), language)
    if (content.length > MAX_EXTERNAL_SUBTITLE_BYTES || !hasLines(toAssSubtitles(content, format))) return null
    const seq = ++droppedCounter
    return {
      id: `${idPrefix}:${seq}:${file.name}`,
      language,
      label,
      format,
      content,
    }
  }))
  return loaded.filter((track): track is ExternalSubtitleTrack => track !== null)
}
