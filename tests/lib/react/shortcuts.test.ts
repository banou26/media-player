import { expect, it } from 'vite-plus/test'

import { keyOf } from '../../../src/lib/react/shortcuts'

it.each([
  ['Caps Lock', 'K', 'KeyK', false, 'k'],
  ['a French keyboard', 'm', 'Semicolon', false, 'm'],
  ['a Russian keyboard', '\u043b', 'KeyK', false, 'k'],
  ['a Russian keyboard', '\u042e', 'Period', true, '>'],
  ['a Russian keyboard', '\u0411', 'Comma', true, '<'],
  ['a Russian keyboard', '?', 'Digit7', true, '?'],
  ['an Arabic keyboard', '\u061f', 'Slash', true, '?'],
  // Shift and a letter is no shortcut
  ['Shift', 'K', 'KeyK', true, 'K'],
  ['Shift on a Russian keyboard', '\u041b', 'KeyK', true, '\u041b'],
  ['any keyboard', 'ArrowLeft', 'ArrowLeft', false, 'ArrowLeft'],
])('with %s, %s (%s, with Shift: %s) is %s', (_, key, code, shiftKey, name) => {
  expect(keyOf({ key, code, shiftKey })).toBe(name)
})
