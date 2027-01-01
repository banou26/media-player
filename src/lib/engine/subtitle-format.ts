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

/** Parses an ASS, SRT, or WebVTT timestamp into seconds. */
export const parseTimestampSec = (raw: string): number | null => {
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(raw.trim())
  if (!match) return null
  const hours = match[1] !== undefined ? Number(match[1]) : 0
  const minutes = Number(match[2])
  const seconds = Number(match[3])
  const ms = Number((match[4] ?? '0').padEnd(3, '0'))
  if (minutes > 59 || seconds > 59) return null
  return (hours * 60 + minutes) * 60 + seconds + ms / 1000
}

/** Returns every cue visible at `time` (in seconds), in file order. */
export const activeSubtitleCues = (cues: readonly SubtitleCue[], time: number): SubtitleCue[] =>
  Number.isFinite(time) ? cues.filter((cue) => cue.start <= time && time < cue.end) : []

export type SubtitleFontPreset = 'none' | 'gandhi' | 'noto' | 'roboto'

export const SUBTITLE_FONT_PRESETS: readonly SubtitleFontPreset[] = ['none', 'gandhi', 'noto', 'roboto']

export const SUBTITLE_FONT_NAMES: Readonly<Record<Exclude<SubtitleFontPreset, 'none'>, string>> = {
  gandhi: 'Gandhi Sans',
  noto: 'Noto Sans',
  roboto: 'Roboto',
}

const DIALOGUE_STYLE_NAMES = new Set([
  'default', 'main', 'dialogue', 'dialog', 'italics', 'italic', 'overlap', 'flashback', 'narration', 'top', 'bottom',
  'subtitle', 'sub',
])

const isDialogueStyleName = (rawName: string): boolean => {
  const name = rawName.trim().toLowerCase()
  if (DIALOGUE_STYLE_NAMES.has(name)) return true
  if (!/^(?:default|main|dialogue)(?:[\s_-]|$)/.test(name)) return false
  return !/(?:^|[\s_-])(?:signs?|titles?|op|ed|songs?|lyrics?|kara(?:oke)?|logos?|credits?)(?:$|[\s_-])/.test(name)
}

/**
 * Replaces the `Fontname` of dialogue styles in an ASS/SSA script while leaving typesetting, sign, title, and song
 * styles untouched. Returns the script unchanged when `preset` is `'none'`.
 */
export const applyDialogueFontOverride = (script: string, preset: SubtitleFontPreset): string => {
  if (preset === 'none') return script
  const targetFont = SUBTITLE_FONT_NAMES[preset]
  const eol = script.includes('\r\n') ? '\r\n' : '\n'
  const lines = script.split(/\r?\n/)
  let inStyles = false
  let nameIndex = -1
  let fontIndex = -1
  let changed = false

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      inStyles = /^\[v4\+? styles\]$/i.test(trimmed)
      nameIndex = -1
      fontIndex = -1
      continue
    }
    if (!inStyles) continue
    if (/^format\s*:/i.test(trimmed)) {
      const fields = parseAssFormat(trimmed).map((field) => field.toLowerCase())
      nameIndex = fields.indexOf('name')
      fontIndex = fields.indexOf('fontname')
      continue
    }
    if (!/^style\s*:/i.test(trimmed) || nameIndex < 0 || fontIndex < 0) continue
    const colon = line.indexOf(':')
    const prefix = line.slice(0, colon + 1)
    const rest = line.slice(colon + 1)
    const leadingSpace = rest.match(/^\s*/)?.[0] ?? ''
    const parts = rest.slice(leadingSpace.length).split(',')
    if (parts.length <= Math.max(nameIndex, fontIndex)) continue
    if (!isDialogueStyleName(parts[nameIndex]!)) continue
    if (parts[fontIndex]!.trim() === targetFont) continue
    parts[fontIndex] = targetFont
    lines[i] = `${prefix}${leadingSpace}${parts.join(',')}`
    changed = true
  }

  return changed ? lines.join(eol) : script
}

export type ParsedAssStyle = {
  Name: string
  Bold: string
  Italic: string
  Underline: string
  [key: string]: string
}

export type ParsedAssDialogue = {
  Layer: number
  Start: number
  End: number
  Style: string
  Name: string
  MarginL: number
  MarginR: number
  MarginV: number
  Effect: string
  Text: { raw: string }
}

export type ParsedAssScript = {
  styles: { format: string[], style: ParsedAssStyle[] }
  events: { format: string[], dialogue: ParsedAssDialogue[] }
}

const KNOWN_FIELDS = [
  'Name', 'Fontname', 'Fontsize', 'PrimaryColour', 'SecondaryColour', 'OutlineColour', 'BackColour',
  'Bold', 'Italic', 'Underline', 'StrikeOut', 'ScaleX', 'ScaleY', 'Spacing', 'Angle', 'BorderStyle',
  'Outline', 'Shadow', 'Alignment', 'MarginL', 'MarginR', 'MarginV', 'Encoding',
  'Layer', 'Start', 'End', 'Style', 'Effect', 'Text',
]

const parseAssFormat = (line: string): string[] => {
  const body = line.match(/Format\s*:\s*(.*)/i)?.[1] ?? ''
  return body.split(/\s*,\s*/).map((field) =>
    KNOWN_FIELDS.find((known) => known.toLowerCase() === field.toLowerCase()) ?? field)
}

const parseAssStyle = (line: string, format: string[]): ParsedAssStyle => {
  const body = line.match(/Style\s*:\s*(.*)/i)?.[1] ?? ''
  const values = body.split(/\s*,\s*/)
  const style: Record<string, string> = {}
  for (let i = 0; i < format.length; i++) style[format[i]!] = values[i] ?? ''
  return style as ParsedAssStyle
}

const parseAssDialogue = (body: string, format: string[]): ParsedAssDialogue => {
  const raw = body.split(',')
  const fields = raw.length > format.length
    ? [...raw.slice(0, format.length - 1), raw.slice(format.length - 1).join(',')]
    : raw
  const dialogue: Record<string, unknown> = {}
  for (let i = 0; i < fields.length; i++) {
    const key = format[i]
    if (!key) continue
    const value = fields[i]!.trim()
    if (key === 'Layer' || key === 'MarginL' || key === 'MarginR' || key === 'MarginV') dialogue[key] = Number(value)
    else if (key === 'Start' || key === 'End') dialogue[key] = parseTimestampSec(value) ?? NaN
    else if (key === 'Text') dialogue[key] = { raw: value }
    else dialogue[key] = value
  }
  return dialogue as ParsedAssDialogue
}

/**
 * Parses `[V4+ Styles]` / `[V4 Styles]` and `[Events]` sections from an ASS/SSA script without loading
 * `ass-compiler`. Keeps raw `Effect` and `Text.raw` strings intact for libass and cue extraction.
 */
export const parseAssScript = (text: string): ParsedAssScript => {
  const result: ParsedAssScript = {
    styles: { format: [], style: [] },
    events: { format: [], dialogue: [] },
  }
  const lines = text.split(/\r?\n/)
  let state: 'none' | 'styles' | 'events' = 'none'
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (/^;/.test(line)) continue
    if (/^\[V4\+? Styles\]/i.test(line)) { state = 'styles'; continue }
    if (/^\[Events\]/i.test(line)) { state = 'events'; continue }
    if (/^\[.*\]/.test(line)) { state = 'none'; continue }
    if (state === 'styles') {
      if (/^Format\s*:/i.test(line)) result.styles.format = parseAssFormat(line)
      else if (/^Style\s*:/i.test(line)) result.styles.style.push(parseAssStyle(line, result.styles.format))
    } else if (state === 'events') {
      if (/^Format\s*:/i.test(line)) result.events.format = parseAssFormat(line)
      else {
        const match = /^Dialogue\s*:\s*(.*)/i.exec(line)
        if (match) result.events.dialogue.push(parseAssDialogue(match[1]!, result.events.format))
      }
    }
  }
  return result
}
