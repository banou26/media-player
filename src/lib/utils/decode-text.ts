import { languageTag } from '../language'

/** What Windows wrote text in before UTF-8, by script, and by language for those in Latin letters. */
const ENCODINGS: Readonly<Record<string, string>> = {
  Arab: 'windows-1256', Cyrl: 'windows-1251', Grek: 'windows-1253', Hans: 'gbk', Hant: 'big5', Hebr: 'windows-1255',
  Jpan: 'shift_jis', Kore: 'euc-kr', Thai: 'windows-874',
  az: 'windows-1254', bs: 'windows-1250', cs: 'windows-1250', et: 'windows-1257', hr: 'windows-1250', hu: 'windows-1250',
  ku: 'windows-1254', lt: 'windows-1257', lv: 'windows-1257', pl: 'windows-1250', ro: 'windows-1250', sk: 'windows-1250',
  sl: 'windows-1250', tr: 'windows-1254', vi: 'windows-1258',
}

/**
 * The text of a file that may be older than UTF-8. UTF-16 is known by its byte order mark. Anything else is UTF-8, unless
 * most of its letters beyond ASCII are damaged in it, and then it is in the old encoding of `language`, or of the viewer's
 * when that names none.
 */
export const decodeText = (bytes: ArrayBuffer, language?: string): string => {
  const [first, second] = new Uint8Array(bytes)
  if (first === 0xff && second === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (first === 0xfe && second === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  const text = new TextDecoder().decode(bytes)
  // most and not any: a UTF-8 file with one damaged letter stays UTF-8
  if ((text.split('\ufffd').length - 1) * 2 <= text.replace(/\p{ASCII}+/gu, '').length) return text
  const locale = new Intl.Locale(languageTag(language) ?? languageTag(navigator.language) ?? 'en').maximize()
  return new TextDecoder(ENCODINGS[locale.script ?? ''] ?? ENCODINGS[locale.language] ?? 'windows-1252').decode(bytes)
}
