import type { ExternalSubtitleFormat } from './subtitle-convert'
import type { SubtitleCue } from './subtitle-format'

import { toAssSubtitles } from './subtitle-convert'
import { activeSubtitleCues, assCue, escapeCueText, lookOf, parseAssScript, parseTimestampSec, stripAssFormatting } from './subtitle-format'

export { activeSubtitleCues, assCue, escapeCueText, lookOf, stripAssFormatting }
export type { Look, SubtitleCue } from './subtitle-format'

const parseAssFallback = (clean: string) =>
  clean.replace(/\r\n?/g, '\n').split('\n').map((line) => {
    const parts = line.replace(/^Dialogue:\s*/i, '').split(',')
    if (!/^Dialogue:/i.test(line) || parts.length < 10) return null
    return assCue(parseTimestampSec(parts[1]!) ?? NaN, parseTimestampSec(parts[2]!) ?? NaN, parts.slice(9).join(','))
  })

const parseAss = (clean: string) => {
  try {
    const { styles, events } = parseAssScript(clean)
    const looks = new Map(styles.style.map((style) => [style.Name, lookOf(style)]))
    if (events.dialogue.length) return events.dialogue.map(({ Start, End, Style, Text }) => assCue(Start, End, Text.raw, looks.get(Style)))
  } catch {
    // Minimal ASS snippets missing headers fail structured parsing; parse their Dialogue lines directly.
  }
  return parseAssFallback(clean)
}

/**
 * Parses `.srt`, `.vtt`, or `.ass` text into sorted plain-text cues in seconds for lightweight DOM
 * rendering where libass/jassub WASM assets cannot run (such as cross-document embeds).
 */
export const parseSubtitleCues = (content: string, format: ExternalSubtitleFormat): SubtitleCue[] =>
  parseAss(toAssSubtitles(content, format)).filter((cue) => cue !== null).sort((a, b) => a.start - b.start)
