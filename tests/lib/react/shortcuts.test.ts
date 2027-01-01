import { expect, it } from 'vite-plus/test'

import {
  findShortcutForKey,
  keyOf,
  normalizeKeybinds,
  resolveShortcutKeys,
  setShortcutKeybind,
  SHORTCUTS,
} from '../../../src/lib/react/shortcuts'
import { clampSeekStep } from '../../../src/lib/utils/seek-window'

it.each([
  ['Caps Lock', 'K', 'KeyK', false, 'k'],
  ['a French keyboard', 'm', 'Semicolon', false, 'm'],
  ['a Russian keyboard', '\u043b', 'KeyK', false, 'k'],
  ['a Russian keyboard', '\u042e', 'Period', true, '>'],
  ['a Russian keyboard', '\u0411', 'Comma', true, '<'],
  ['a Russian keyboard', '?', 'Digit7', true, '?'],
  ['an Arabic keyboard', '\u061f', 'Slash', true, '?'],
  ['Shift', 'K', 'KeyK', true, 'K'],
  ['Shift with lowercase key', 'i', 'KeyI', true, 'I'],
  ['Shift on a Russian keyboard', '\u041b', 'KeyK', true, 'K'],
  ['Shift on a Russian keyboard for I', '\u0428', 'KeyI', true, 'I'],
  ['any keyboard', 'ArrowLeft', 'ArrowLeft', false, 'ArrowLeft'],
])('with %s, %s (%s, with Shift: %s) is %s', (_, key, code, shiftKey, name) => {
  expect(keyOf({ key, code, shiftKey })).toBe(name)
})

it('clamps seek step to integer seconds between 1 and 50', () => {
  expect(clampSeekStep(0)).toBe(1)
  expect(clampSeekStep(-10)).toBe(1)
  expect(clampSeekStep(10.6)).toBe(11)
  expect(clampSeekStep(99)).toBe(50)
  expect(clampSeekStep(Number.NaN)).toBe(5)
})

it('normalizes, resolves, and remaps keybinds while rejecting reserved keys and resolving conflicts', () => {
  expect(normalizeKeybinds({
    mute: ['n'],
    fullScreen: ['Escape'],
    shortcutList: ['h'],
    unknown: ['q'],
    skip: [],
  })).toEqual({ mute: ['n'] })

  const mute = SHORTCUTS.find((s) => s.id === 'mute')!
  expect(resolveShortcutKeys(mute, { mute: ['n'] })).toEqual(['n'])
  expect(findShortcutForKey('n', { mute: ['n'] })?.shortcut.id).toBe('mute')
  expect(findShortcutForKey('m', { mute: ['n'] })).toBeUndefined()

  // Reject reserved keys.
  expect(setShortcutKeybind({ mute: ['n'] }, 'mute', 0, 'Escape')).toEqual({ mute: ['n'] })
  expect(setShortcutKeybind({ mute: ['n'] }, 'mute', 0, 'Tab')).toEqual({ mute: ['n'] })
  expect(setShortcutKeybind({ mute: ['n'] }, 'mute', 0, '?')).toEqual({ mute: ['n'] })

  // Custom override wins over another shortcut's default, and clears matching custom override.
  const reassigned = setShortcutKeybind({ mute: ['n'] }, 'fullScreen', 0, 'n')
  expect(reassigned).toEqual({ fullScreen: ['n'] })
  expect(findShortcutForKey('n', reassigned)?.shortcut.id).toBe('fullScreen')

  // Restoring default drops the override entry.
  expect(setShortcutKeybind(reassigned, 'fullScreen', 0, 'f')).toEqual({})
})
