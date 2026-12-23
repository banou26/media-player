import type { ExternalSubtitleFormat } from './subtitle-convert'

import { parse } from 'ass-compiler'

import { toAssSubtitles } from './subtitle-convert'

/** One timed subtitle cue, in seconds into playback, ready for DOM overlay rendering. */
export type SubtitleCue = {
  start: number
  end: number
  text: string
  /** The text as WebVTT writes it, where some of it is in italics, bold or underlined. */
  markup?: string
}

const LOOKS = ['i', 'b', 'u'] as const
/** What of the look of a line goes along where only its text is shown: italics, bold and underline. */
export type Look = Partial<Record<typeof LOOKS[number], boolean>>

/** What a style gives to its lines. */
export const lookOf = ({ Italic, Bold, Underline }: Record<'Italic' | 'Bold' | 'Underline', string>): Look =>
  ({ i: !!Number(Italic), b: !!Number(Bold), u: !!Number(Underline) })

/** A line of an ASS script without its drawings, its overrides still in it. */
const writtenPart = (raw: string) => raw
  .replace(/\{[^}]*\\p[1-9][^}]*\}[\s\S]*?(?=\{[^}]*\\p0[^}]*\}|$)/g, '')
  .replace(/\\[Nn]/g, '\n')
  .replace(/\\h/g, ' ')
  .trim()

/** Strips ASS drawing blocks and override tags, leaving plain display text with newlines. */
export const stripAssFormatting = (raw: string): string => writtenPart(raw).replace(/\{[^}]*\}/g, '').trim()

export const escapeCueText = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')

const markupOf = (raw: string, style: Look) => {
  let look = style
  return writtenPart(raw).replace(/\{([^}]*)\}|[^{]+/g, (part, overrides?: string) => {
    if (overrides === undefined) {
      return LOOKS.reduce((inner, name) => look[name] ? `<${name}>${inner}</${name}>` : inner, escapeCueText(part))
    }
    // `\r` goes back to the style, and so does one without a value. Bold can be a weight too, and `\bord` is none of them.
    for (const [, name, value] of overrides.matchAll(/\\(?:r|([ibu])(\d*)(?![a-z]))/g)) {
      look = name ? { ...look, [name]: value ? value === '1' || Number(value) > 500 : style[name as keyof Look] } : style
    }
    return ''
  })
}

/** The cue of an ASS line in that style, null for one that shows no text. */
export const assCue = (start: number, end: number, raw: string, style: Look = {}): SubtitleCue | null => {
  const text = stripAssFormatting(raw)
  if (!text || !(end > start)) return null
  const markup = markupOf(raw, style)
  return { start, end, text, ...markup.includes('<') ? { markup } : {} }
}

const parseTimestampSec = (raw: string): number | null => {
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(raw.trim())
  if (!match) return null
  const hours = match[1] !== undefined ? Number(match[1]) : 0
  const minutes = Number(match[2])
  const seconds = Number(match[3])
  const ms = Number((match[4] ?? '0').padEnd(3, '0'))
  if (minutes > 59 || seconds > 59) return null
  return (hours * 60 + minutes) * 60 + seconds + ms / 1000
}

const parseAssFallback = (clean: string) =>
  clean.replace(/\r\n?/g, '\n').split('\n').map((line) => {
    const parts = line.replace(/^Dialogue:\s*/i, '').split(',')
    if (!/^Dialogue:/i.test(line) || parts.length < 10) return null
    return assCue(parseTimestampSec(parts[1]!) ?? NaN, parseTimestampSec(parts[2]!) ?? NaN, parts.slice(9).join(','))
  })

const parseAss = (clean: string) => {
  try {
    const { styles, events } = parse(clean)
    const looks = new Map(styles.style.map((style) => [style.Name, lookOf(style)]))
    if (events.dialogue.length) return events.dialogue.map(({ Start, End, Style, Text }) => assCue(Start, End, Text.raw, looks.get(Style)))
  } catch {
    // Minimal ASS snippets missing headers fail `parse`; parse their Dialogue lines directly.
  }
  return parseAssFallback(clean)
}

/**
 * Parses `.srt`, `.vtt`, or `.ass` text into sorted plain-text cues in seconds for lightweight DOM
 * rendering where libass/jassub WASM assets cannot run (such as cross-document embeds).
 */
export const parseSubtitleCues = (content: string, format: ExternalSubtitleFormat): SubtitleCue[] =>
  parseAss(toAssSubtitles(content, format)).filter((cue) => cue !== null).sort((a, b) => a.start - b.start)

/** Returns every cue visible at `time` (in seconds), in file order. */
export const activeSubtitleCues = (cues: readonly SubtitleCue[], time: number): SubtitleCue[] =>
  Number.isFinite(time) ? cues.filter((cue) => cue.start <= time && time < cue.end) : []
