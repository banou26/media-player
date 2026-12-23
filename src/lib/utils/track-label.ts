import type { LanguageTrack } from '../language'
import type { Labels } from '../react/labels'

import { LABELS, fill } from '../labels'

export type LabelledTrack = {
  streamIndex: number
  title: string
  language: string
  flags?: LanguageTrack['flags']
}

/** One row of a track menu, already named. Mirrors `TrackChoice` without importing the store. */
export type NamedTrack = {
  id: string | number
  label: string
}

/**
 * Human name for a track's language tag, in `locale`, else in the browser's language. `fallback: 'none'` is what makes
 * an unknown tag come back undefined instead of echoing itself, so the caller can fall through to the title.
 */
export const displayLanguage = (language: string | undefined, locale?: string): string | undefined => {
  if (!language || language === 'und') return undefined
  try {
    return new Intl.DisplayNames([locale ?? (navigator.language || 'en')], { type: 'language', fallback: 'none' }).of(language) || undefined
  } catch {
    return undefined
  }
}

const tidy = (title: string | undefined) => title?.replace(/_/g, ' ').trim() || undefined

/** The words for what a file marks a track as. The first that fits names the track. */
const MARKS = [
  ['forced', LABELS.forced],
  ['commentary', LABELS.commentary],
  ['description', LABELS.audioDescription],
  ['hearingImpaired', LABELS.hearingImpaired],
] as const

/**
 * Names a set of tracks for a menu, by language, falling back to the title then the stream index, in the language of
 * `labels` (English without). The title is appended only to break a tie, because on a MultiSub release every title is
 * the same source tag and titling every row gives nine identical entries. Where it breaks none, what the file marks the
 * track as takes its place.
 */
export const labelTracks = <T extends LabelledTrack>(tracks: T[], labels?: Labels): { track: T, label: string }[] => {
  const format: Labels['format'] = labels?.format ?? ((label, ...[values]) => fill(label, values))
  const bases = tracks.map((track) =>
    displayLanguage(track.language, labels?.locale) ?? tidy(track.title) ?? format(LABELS.track, { number: track.streamIndex }))
  return tracks.map((track, index) => {
    const base = bases[index]!
    const namesakes = tracks.filter((_, other) => other !== index && bases[other] === base)
    if (!namesakes.length) return { track, label: base }
    const title = tidy(track.title)
    const told = title && title !== base && !namesakes.some((other) => tidy(other.title) === title)
    const mark = told ? undefined : MARKS.find(([flag]) => track.flags?.[flag])
    const detail = mark ? format(mark[1]) : title
    return { track, label: detail && detail !== base ? `${base} (${detail})` : base }
  })
}

/**
 * Names the engine's streams once, on the way into the store, so the menu only ever reads rows.
 *
 * The store's ids are opaque so a source that owns its own player can use its own track ids; the id
 * here is the libav stream index, which is what this half of the code has to say.
 */
export const toNamedTracks = <T extends LabelledTrack>(tracks: T[], labels?: Labels): NamedTrack[] =>
  labelTracks(tracks, labels).map(({ track, label }) => ({ id: track.streamIndex, label }))
