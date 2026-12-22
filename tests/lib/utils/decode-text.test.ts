import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { decodeText } from '../../../src/lib/utils/decode-text'

const decode = (bytes: number[], language?: string) => decodeText(Uint8Array.from(bytes).buffer, language)
const utf8 = (text: string) => [...new TextEncoder().encode(text)]

afterEach(() => { vi.unstubAllGlobals() })

describe('decodeText', () => {
  it('follows a byte order mark', () => {
    expect(decode([0xff, 0xfe, 0xe9, 0x00, 0x20, 0x04])).toBe('éР')
    expect(decode([0xfe, 0xff, 0x00, 0xe9, 0x04, 0x20])).toBe('éР')
    expect(decode([0xef, 0xbb, 0xbf, ...utf8('éР')])).toBe('éР')
  })

  it('reads UTF-8 whatever the language, also with a damaged letter', () => {
    expect(decode(utf8('Déjà vu'), 'ru')).toBe('Déjà vu')
    expect(decode([...utf8('Привет, '), 0xd0, ...utf8('мир')], 'ru')).toBe('Привет, \ufffdмир')
    expect(decode([])).toBe('')
  })

  it.each([
    ['fr', 'Déjà vu', [0x44, 0xe9, 0x6a, 0xe0, 0x20, 0x76, 0x75]],
    ['pl', 'Są źli', [0x53, 0xb9, 0x20, 0x9f, 0x6c, 0x69]],
    ['uk', 'Привіт', [0xcf, 0xf0, 0xe8, 0xe2, 0xb3, 0xf2]],
    ['el', 'Άλλο', [0xa2, 0xeb, 0xeb, 0xef]],
    ['tr', 'Işık', [0x49, 0xfe, 0xfd, 0x6b]],
    ['ja', 'こんにちは', [0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd]],
    ['ko', '안녕', [0xbe, 0xc8, 0xb3, 0xe7]],
    ['zh-CN', '你好', [0xc4, 0xe3, 0xba, 0xc3]],
    ['zh-Hant', '你好', [0xa7, 0x41, 0xa6, 0x6e]],
  ])('reads what Windows wrote in %s before UTF-8, %s', (language, text, bytes) => {
    expect(decode(bytes, language)).toBe(text)
    // the viewer's language stands in for one that is not known
    vi.stubGlobal('navigator', { language })
    expect(decode(bytes)).toBe(text)
    expect(decode(bytes, 'und')).toBe(text)
  })
})
