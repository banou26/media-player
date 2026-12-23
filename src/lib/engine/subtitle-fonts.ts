// a letter of a script that neither face has
const OTHER_SCRIPT = /(?=\p{L})[^\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Hebrew}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\p{Script=Common}\p{Script=Inherited}]/u
// an emoji, or another sign that neither face has. In some browsers `\p{Extended_Pictographic}` has the notes of songs too
const OTHER_SIGN = /\p{Emoji_Presentation}|[⁰⁶⁹₀-₎₸-₾฿☠☢☣☮☹✈✉✌✍✏✔-✘✝❄❣❤]/u

let kanji: Set<string> | undefined
/** The kanji `noto-sans-jp.otf` is cut to, those of JIS X 0208: rows 1 to 84 of EUC-JP, two bytes each. */
const isKanji = (letter: string) => {
  kanji ??= new Set(new TextDecoder('euc-jp').decode(
    Uint8Array.from({ length: 84 * 94 * 2 }, (_, index) => 0xa1 + (index % 2 ? (index >> 1) % 94 : Math.floor(index / 188))),
  ))
  return kanji.has(letter)
}

/**
 * Whether a text has letters or signs that neither face of the subtitle renderer draws: `liberation sans` has the Latin,
 * Greek, Cyrillic and Hebrew ones, and the Japanese face kana and the kanji Japanese uses, which much of Chinese is not
 * among. Emoji are in neither.
 */
export const needsSystemFonts = (text: string): boolean =>
  OTHER_SCRIPT.test(text) || OTHER_SIGN.test(text) || (text.match(/\p{Script=Han}/gu) ?? []).some((letter) => !isKanji(letter))
