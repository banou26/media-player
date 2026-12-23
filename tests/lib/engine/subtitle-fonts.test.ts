import { expect, it } from 'vite-plus/test'

import { needsSystemFonts } from '../../../src/lib/engine/subtitle-fonts'

it.each(['Déjà vu, señor?', 'Tôi sẽ gặp bạn', 'Їжак, мир', 'Άλλο', 'שלום', 'こんにちは、東京の人々ー', '１２３ ♪♫ ♥★ x² ⁴ €₩'])(
  'the renderer has the letters of %s', (text) => expect(needsSystemFonts(text)).toBe(false),
)

it.each(['안녕하세요', 'مرحبا', 'สวัสดี', 'नमस्ते', 'Բարեւ', '你们好', '你說', 'Seoul (서울)', 'Nice 😀', 'H₂O', '₹50', '❤', '✔'])(
  'the renderer lacks letters of %s', (text) => expect(needsSystemFonts(text)).toBe(true),
)
