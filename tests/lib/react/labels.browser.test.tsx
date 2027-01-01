import type { MediaDetails } from '../../../src/lib'
import type { DelegatedTracks } from '../../../src/lib/react/media'
import type { PlaybackErrorEntry, SourceState, SubtitleSettingsControl } from '../../../src/lib/react/source-feature'

import { describe, expect, it, vi } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { usePlayer } from '../../../src/lib/react/player'
import { LABELS, labelledError } from '../../../src/lib/labels'
import { LANGUAGES } from '../../../src/lib/react/labels'
import { playerAssets } from '../../../src/asset-urls'
import { createFakeRemoteMedia } from './remote-media.fixture'
import { leftOf } from './text.fixture'

/**
 * Every label the chrome shows, read off one player walked through every state that shows one.
 *
 * The states a remote media cannot reach (a playback failure, the burn-in picture in picture of Gecko, the volume
 * normalizer) are written into the store by a child, which renders inside it: what is read is the chrome's text for a
 * state, not how the state came about.
 */
const DURATION = 120
const CHAPTERS = [
  { start: 0, end: 10, title: 'Prologue' },
  { start: 10, end: 30, title: 'Opening' },
  { start: 30, end: 70, title: 'Episode' },
  { start: 70, end: 90, title: 'Ending' },
  { start: 90, end: 120, title: '' },
]
const LINES = '1\n00:00:01,000 --> 00:00:03,000\nGood evening\n'
const AT = Date.UTC(2026, 7, 11, 17, 49, 24)
const ERRORS: PlaybackErrorEntry[] = [
  { at: AT, lastAt: AT, count: 1, atMediaTime: 819, message: 'the media element failed', detail: 'MediaError code 3', recovered: true },
  { at: AT + 60_000, lastAt: AT + 120_000, count: 40, message: 'the source refused', recovered: false },
]
const DETAILS: MediaDetails = { width: 3840, height: 2160, hdr: true, videoCodec: 'hevc', software: true, sound: { codec: 'eac3', channels: 2 } }

const sized = (width = 960, height = 540) => {
  const container = document.createElement('div')
  container.style.cssText = `width: ${width}px; height: ${height}px;`
  document.body.append(container)
  return { container }
}

const store: { set?: (state: Partial<SourceState>) => void } = {}
const Store = () => {
  store.set = usePlayer((state) => state.setSourceState)
  return null
}

const tracks = (options: { id: string, label: string }[], selectedId: string | null, more: Partial<DelegatedTracks['selection']> = {}): DelegatedTracks => ({
  selection: { options, selectedId, select: () => {}, ...more },
})

/** The player under test, its media, its store, and a rerender with the host's fullscreen on or off. */
const mount = async ({ language, width, height, pictureInPicture = true, episodeNavigation = false, sourceSwitch = false }: { language?: string, width?: number, height?: number, pictureInPicture?: boolean, episodeNavigation?: boolean, sourceSwitch?: boolean } = {}) => {
  const media = createFakeRemoteMedia({ duration: DURATION })
  const player = (active: boolean) => (
    <MediaPlayer
      media={media}
      {...language ? { language } : {}}
      subtitles={tracks([{ id: 'en', label: 'English' }], 'en', { select: () => Promise.reject(new Error('refused')) })}
      audioTracks={tracks([{ id: 'ja', label: 'Japanese' }, { id: 'en', label: 'English' }], 'ja')}
      quality={tracks([{ id: '1080', label: '1080p' }, { id: '720', label: '720p' }], null, { offLabel: 'Auto' })}
      chapters={CHAPTERS}
      bookmarks={[{ time: 40 }]}
      onBookmarksChange={() => {}}
      externalSubtitles={[{ id: 'lines', label: 'Lines', language: 'und', format: 'srt', content: LINES }]}
      {...pictureInPicture ? { pictureInPicture: { onArmedChange: () => {} } } : {}}
      {...episodeNavigation ? { episodeNavigation: { previous: { request: () => {} }, next: { request: () => {} } } } : {}}
      {...sourceSwitch ? { sourceSwitch: { request: () => {} } } : {}}
      fullscreen={{ active, request: () => {} }}
    >
      <Store />
    </MediaPlayer>
  )
  const screen = await render(player(false), sized(width, height))
  await expect.poll(() => !!screen.container.querySelector('button.settings'), { timeout: 5_000 }).toBe(true)
  return { screen, media, root: screen.container, set: store.set!, fullscreen: (active: boolean) => screen.rerender(player(active)) }
}

const button = (root: ParentNode, name: string) => root.querySelector(`button.${name}`) as HTMLButtonElement

/**
 * What a tooltip says once its control is hovered, `look` run while it shows. The pointer is placed on the control
 * first: with the fullscreen kept by the host, a tooltip closes on a resize of the window unless the pointer is on it,
 * and a viewport change made by an earlier case can arrive late.
 */
const tooltip = async (root: ParentNode, id: string, look?: () => void) => {
  const anchor = root.querySelector(`[data-tooltip-id="${id}"]`) as HTMLElement
  const shown = () => root.querySelector(`[role="tooltip"][id="${id}"]`)
  await expect.poll(() => !shown(), { timeout: 5_000 }).toBe(true)
  const { left, top, width, height } = anchor.getBoundingClientRect()
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: left + width / 2, clientY: top + height / 2, bubbles: true, pointerType: 'mouse' }))
  anchor.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  await expect.poll(() => shown()?.textContent ?? '', { timeout: 5_000, interval: 10 }).not.toBe('')
  const text = shown()!.textContent!
  look?.()
  anchor.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
  await expect.poll(() => !!shown(), { timeout: 5_000, interval: 10 }).toBe(false)
  return text
}

const rows = (root: ParentNode, popover: string) =>
  [...root.querySelectorAll(`.popover.${popover} > div`)].map((row) => row.textContent ?? '')

const row = (root: ParentNode, popover: string, index: number) =>
  root.querySelectorAll<HTMLElement>(`.popover.${popover} > div`)[index]!

/** The settings menu's rows in `mount`'s player, which stand in this order in every language. */
const SETTINGS = ['Audio', 'Subtitles', 'Quality', 'Chapters', 'Playback speed']
const setting = (root: ParentNode, name: string) => row(root, 'menu', SETTINGS.indexOf(name))

/** Until what was pressed or told has been drawn. */
const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))

/** Turns on the subtitles that have lines, from the open menu, and goes through the settings to the page that lists them. */
const openLines = async (root: ParentNode, look: (settings: string) => void) => {
  row(root, 'track-list', rows(root, 'track-list').findIndex((text) => text.startsWith('Lines'))).click()
  await settle()
  button(root, 'subtitles').click()
  await settle()
  button(root, 'subtitle-options-btn').click()
  await settle()
  look(rows(root, 'subtitle-settings').join(' | '))
  row(root, 'subtitle-settings', 2).click()
  await settle()
}

/** Every text the chrome showed, by where it showed it, in the order the walk reached it. */
const walk = async ({ root, media, fullscreen }: Awaited<ReturnType<typeof mount>>) => {
  const seen: [string, string][] = []
  const see = (where: string, text: string | null | undefined) => { seen.push([where, text ?? '']) }
  const name = (control: string) => see(`${control} name`, button(root, control).getAttribute('aria-label'))
  const tip = async (id: string, where = id) => see(`${where} tooltip`, await tooltip(root, id))

  for (const control of ['play', 'sound', 'subtitles', 'settings', 'picture-in-picture', 'full-screen']) name(control)
  for (const id of ['play', 'sound', 'volume-slider', 'subtitles', 'settings', 'picture-in-picture', 'full-screen']) await tip(id)

  await media.play()
  await settle()
  name('play')
  await tip('play', 'playing play')

  media.muted = true
  media.dispatchEvent(new Event('volumechange'))
  await settle()
  await tip('sound', 'muted sound')
  media.muted = false
  media.dispatchEvent(new Event('volumechange'))

  media.dispatchEvent(new Event('enterpictureinpicture'))
  await settle()
  await tip('picture-in-picture', 'active picture-in-picture')
  media.dispatchEvent(new Event('leavepictureinpicture'))

  await fullscreen(true)
  await settle()
  await tip('full-screen', 'active full-screen')
  await fullscreen(false)

  button(root, 'subtitles').click()
  await expect.poll(() => rows(root, 'track-list').length, { timeout: 5_000 }).toBeGreaterThan(0)
  see('subtitles menu', rows(root, 'track-list').join(' | '))
  row(root, 'track-list', 2).click()
  await expect.poll(() => !!root.querySelector('.track-list .failed'), { timeout: 5_000 }).toBe(true)
  see('subtitles menu failed', root.querySelector('.track-list .failed')!.textContent)
  await openLines(root, (settings) => see('subtitle settings menu', settings))
  see('lines menu', rows(root, 'cue-sync').join(' | '))
  button(root, 'subtitles').click()

  button(root, 'settings').click()
  await expect.poll(() => rows(root, 'menu').length, { timeout: 5_000 }).toBeGreaterThan(0)
  see('settings menu', rows(root, 'menu').join(' | '))
  setting(root, 'Audio').click()
  await settle()
  see('audio menu', rows(root, 'track-list').join(' | '))
  root.querySelector<HTMLElement>('.popover .back')!.click()
  await settle()
  setting(root, 'Quality').click()
  await settle()
  see('quality menu', rows(root, 'track-list').join(' | '))
  root.querySelector<HTMLElement>('.popover .back')!.click()
  await settle()
  setting(root, 'Chapters').click()
  await settle()
  see('chapters menu', rows(root, 'chapters').join(' | '))
  see('saved moment buttons', [...root.querySelectorAll('.moment button')].map((button) => button.ariaLabel).join(' | '))
  root.querySelector<HTMLElement>('.popover .back')!.click()
  await settle()
  setting(root, 'Playback speed').click()
  await settle()
  see('speed menu', root.querySelector('.playback-rate .back')!.textContent)
  see('speed presets', [...root.querySelectorAll('.playback-rate .options > div')].map((preset) => preset.textContent?.trim()).join(' | '))
  see('speed readout', root.querySelector('.playback-rate .slider')!.textContent)
  button(root, 'settings').click()

  media.playbackRate = 1.25
  media.dispatchEvent(new Event('ratechange'))
  store.set!({ volumeNormalizer: { enabled: true, available: true, setEnabled: () => {} } })
  await settle()
  button(root, 'settings').click()
  await settle()
  see('settings menu at 1.25', rows(root, 'menu').join(' | '))
  store.set!({ volumeNormalizer: { enabled: true, available: false, setEnabled: () => {} } })
  await settle()
  see('settings menu refused', rows(root, 'menu').join(' | '))
  store.set!({ details: DETAILS, frameRate: 24_000 / 1001 })
  await settle()
  see('details row', rows(root, 'menu').at(-1))
  row(root, 'menu', rows(root, 'menu').length - 1).click()
  await settle()
  see('details menu', [...root.querySelectorAll('.popover > div')].map((row) => row.textContent).join(' | '))
  button(root, 'settings').click()

  media.advanceTo(15)
  await expect.poll(() => root.querySelector('button.skip-chapter')?.textContent ?? '', { timeout: 5_000 }).not.toBe('')
  see('opening offer', root.querySelector('button.skip-chapter')!.textContent)
  media.advanceTo(75)
  await expect.poll(() => root.querySelector('button.skip-chapter')?.textContent, { timeout: 5_000 }).not.toBe(seen.at(-1)![1])
  see('ending offer', root.querySelector('button.skip-chapter')!.textContent)

  media.advanceTo(DURATION)
  await settle()
  name('play')
  await tip('play', 'ended play')

  const writeText = vi.fn((_text: string) => Promise.resolve())
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  try {
    store.set!({ playbackErrors: ERRORS })
    await expect.poll(() => !!button(root, 'errors'), { timeout: 5_000 }).toBe(true)
    name('errors')
    await tip('errors')
    button(root, 'errors').click()
    await settle()
    see('errors header', root.querySelector('.error-list .back')!.textContent)
    name('copy')
    see('errors when', [...root.querySelectorAll('.error-list .when')].map((when) => when.textContent).join(' | '))
    const copy = button(root, 'copy').textContent
    button(root, 'copy').click()
    await expect.poll(() => root.querySelector('button.copy')?.textContent, { timeout: 5_000 }).not.toBe(copy)
    see('errors copied', root.querySelector('button.copy')!.textContent)
    button(root, 'errors').click()
  } finally {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }

  // an alert, so that it is heard as well
  const failure = () => root.querySelector('[role=alert]')?.textContent
  store.set!({ playbackError: new Error('Video packet: Invalid data found when processing input') })
  await settle()
  see('failed', failure())
  store.set!({ playbackError: labelledError('This browser cannot play the codecs in this file: {codecs}', { codecs: 'hvc1.1.6.L120.90' }) })
  await settle()
  see('engine failed', failure())
  store.set!({ playbackError: null })

  return seen
}

/** The same for the burn-in picture in picture of a browser with no window to open, which takes the control's place. */
const walkBurnIn = async ({ root }: Awaited<ReturnType<typeof mount>>) => {
  const seen: [string, string][] = []
  const see = (where: string, text: string | null | undefined) => { seen.push([where, text ?? '']) }
  const toggle = () => {}

  store.set!({ pictureInPictureMode: 'window', togglePictureInPicture: toggle })
  await settle()
  see('window name', button(root, 'picture-in-picture').getAttribute('aria-label'))
  see('window tooltip', await tooltip(root, 'picture-in-picture'))

  store.set!({ pictureInPictureMode: 'burn-in', subtitleTracks: [] })
  await settle()
  see('burn-in name', button(root, 'picture-in-picture').getAttribute('aria-label'))
  see('no subtitles tooltip', await tooltip(root, 'picture-in-picture'))
  store.set!({ subtitleTracks: [{ id: 'en', label: 'English' }] })
  await settle()
  see('burn-in tooltip', await tooltip(root, 'picture-in-picture'))
  store.set!({ burnedInSubtitles: true })
  await expect.poll(() => !!root.querySelector('[role="status"] .text'), { timeout: 5_000 }).toBe(true)
  see('burned in tooltip', await tooltip(root, 'picture-in-picture'))
  see('burned in hint', root.querySelector('[role="status"] .text')!.textContent)
  return seen
}

const clock = (at: number, locale?: string) => new Date(at).toLocaleTimeString(locale)

const ENGLISH: [string, string][] = [
  ['play name', 'Play'],
  ['sound name', 'Mute'],
  ['subtitles name', 'Subtitles'],
  ['settings name', 'Settings'],
  ['picture-in-picture name', 'Picture in picture'],
  ['full-screen name', 'Full screen'],
  ['play tooltip', 'Play (k)'],
  ['sound tooltip', 'Mute (m)'],
  ['volume-slider tooltip', '100%'],
  ['subtitles tooltip', 'Subtitles'],
  ['settings tooltip', 'Settings'],
  ['picture-in-picture tooltip', 'Picture in picture'],
  ['full-screen tooltip', 'Full screen (f)'],
  ['play name', 'Pause'],
  ['playing play tooltip', 'Pause (k)'],
  ['muted sound tooltip', 'Unmute (m)'],
  ['active picture-in-picture tooltip', 'Exit picture in picture'],
  ['active full-screen tooltip', 'Exit full screen (f)'],
  ['subtitles menu', 'Subtitles | Disable | EnglishNative✓ | LinesExternal'],
  ['subtitles menu failed', 'Could not switch. Try again.'],
  ['subtitle settings menu', 'Subtitle settings | Timing offset0.0s-0.5s-0.1s+0.1s+0.5s | Which line do you hear? | Dialogue fontOriginalGandhi SansNoto SansRoboto | Text size-100%+ | Background75%0%25%50%75%100%'],
  ['lines menu', 'Which line do you hear? | Good evening0:01'],
  ['settings menu', 'Audio | Subtitles | QualityAuto | Chapters | Playback speed(Default) | Keyboard shortcuts'],
  ['audio menu', 'Audio | Japanese✓ | English'],
  ['quality menu', 'Quality | Auto✓ | 1080p | 720p'],
  ['chapters menu', 'Chapters | Prologue0:00 | Opening0:10 | Episode0:30 | Saved moment0:40 | Ending1:10 | Chapter 51:30 | Save this moment'],
  ['saved moment buttons', 'Rename | Remove'],
  ['speed menu', 'Playback speed'],
  ['speed presets', '0.5x | 1x | 1.5x | 2x | 2.5x | 3x | 3.5x | 4x'],
  ['speed readout', '1.00x'],
  ['settings menu at 1.25', 'Audio | Subtitles | QualityAuto | Chapters | Playback speed1.25 | Normalize volume | Keyboard shortcuts'],
  ['settings menu refused', 'Audio | Subtitles | QualityAuto | Chapters | Playback speed1.25 | Normalize volumeUnavailable | Keyboard shortcuts'],
  ['details row', 'Details'],
  ['details menu', 'Details | Picture3840 × 2160, HDR | Frame rate23.98 per second | Video formatHEVC | SoundDolby Digital Plus, stereo | Decoded byprocessor'],
  ['opening offer', 'Skip Opening'],
  ['ending offer', 'Skip Ending'],
  ['play name', 'Replay'],
  ['ended play tooltip', 'Replay (k)'],
  ['errors name', 'Playback errors (41)'],
  ['errors tooltip', 'Playback errors (41)'],
  ['errors header', 'Playback errors (41)Copy'],
  ['copy name', 'Copy the errors'],
  ['errors when', `${clock(AT)} at 13:39 recovered | ${clock(AT + 60_000)} to ${clock(AT + 120_000)}×40`],
  ['errors copied', 'Copied'],
  ['failed', 'Playback failed'],
  ['engine failed', 'This browser cannot play the codecs in this file: hvc1.1.6.L120.90'],
]

const ENGLISH_BURN_IN: [string, string][] = [
  ['window name', 'Picture in picture'],
  ['window tooltip', 'Picture in picture'],
  ['burn-in name', 'Put the subtitles in the video'],
  ['no subtitles tooltip', 'This file has no subtitles'],
  ['burn-in tooltip', 'Put the subtitles in the picture'],
  ['burned in tooltip', 'Subtitles are in the picture'],
  ['burned in hint', 'Now click your browser\'s pop out button'],
]

describe('the labels', () => {
  it('are the English the chrome has always shown', async () => {
    expect(await walk(await mount())).toEqual(ENGLISH)
  }, 60_000)

  it('of the burn-in picture in picture are its English too', async () => {
    expect(await walkBurnIn(await mount({ pictureInPicture: false }))).toEqual(ENGLISH_BURN_IN)
  }, 30_000)
})

const fetched = (pattern: RegExp) => performance.getEntriesByType('resource').some(({ name }) => pattern.test(name))
const FORMATTER = /@formatjs|intl-messageformat/
const CATALOGUE = /\/locales\/[\w-]+\.json/

// what a walk in another language shows the same as the English one, by where
const unchanged = (seen: [string, string][]) => seen.filter(([, text], index) => text === ENGLISH[index]![1]).map(([where]) => where)

// a player given a language shows English until its catalogue has loaded
const translated = async (root: ParentNode) => {
  await expect.poll(() => button(root, 'play').getAttribute('aria-label'), { timeout: 10_000 }).not.toBe('Play')
}

/** A player of the local file with three subtitle tracks, and a rerender of it in another language. */
const mountFile = async (language?: string) => {
  const fixture = '/languages.mkv'
  const size = Number((await fetch(fixture, { method: 'HEAD' })).headers.get('content-length'))
  if (!size) throw new Error('run `node scripts/fixture.mjs` to generate the test media')
  const read = async (offset: number, length: number) =>
    (await fetch(fixture, { headers: { range: `bytes=${offset}-${Math.min(offset + length, size) - 1}` } })).arrayBuffer()
  const player = (language?: string) => <MediaPlayer size={size} read={read} {...playerAssets} {...language ? { language } : {}} />
  const screen = await render(player(language), sized())
  await expect.poll(() => !!screen.container.querySelector('button.subtitles'), { timeout: 30_000 }).toBe(true)
  return { root: screen.container, rerender: (language: string) => screen.rerender(player(language)) }
}

const fileTracks = (root: ParentNode) =>
  [...root.querySelectorAll('.track-list > div:not(.track-footer-action)')].slice(2).map((row) => row.querySelector('.track-label')?.textContent ?? row.textContent!)

describe('a player given no language', () => {
  // after the English walks above, in this file's own page: FormatJS and a catalogue come only with a language
  it('fetched no formatter and no catalogue', () => {
    expect(fetched(FORMATTER)).toBe(false)
    expect(fetched(CATALOGUE)).toBe(false)
  })
})

describe('a player given a language', () => {
  it('shows every label in French, but the few French writes as English', async () => {
    const player = await mount({ language: 'fr' })
    await translated(player.root)
    // the control for the test above
    expect(fetched(FORMATTER) && fetched(CATALOGUE)).toBe(true)
    const seen = await walk(player)
    expect(seen.map(([where]) => where)).toEqual(ENGLISH.map(([where]) => where))
    expect(unchanged(seen)).toEqual(['play name', 'playing play tooltip', 'audio menu'])
    const shown = Object.fromEntries(seen)
    expect(shown['settings menu']).toBe('Audio | Sous-titres | QualitéAuto | Chapitres | Vitesse de lecture(Normale) | Raccourcis clavier')
    expect(shown['speed presets']).toBe('0,5x | 1x | 1,5x | 2x | 2,5x | 3x | 3,5x | 4x')
    expect(shown['speed readout']).toBe('1,00x')
    expect(shown['volume-slider tooltip']).toBe(new Intl.NumberFormat('fr', { style: 'percent' }).format(1))
    expect(shown['errors when']).toBe(`${clock(AT, 'fr')} position 13:39 lecture rétablie | de ${clock(AT + 60_000, 'fr')} à ${clock(AT + 120_000, 'fr')}\u00d740`)
    expect(shown['engine failed']).toBe('Ce navigateur ne peut pas lire les codecs de ce fichier\u00a0: hvc1.1.6.L120.90')
  }, 60_000)

  it('shows every label in German, but the few German writes as English', async () => {
    const player = await mount({ language: 'de' })
    await translated(player.root)
    const seen = await walk(player)
    expect(unchanged(seen)).toEqual(['play name', 'playing play tooltip', 'audio menu', 'details row'])
    expect(Object.fromEntries(seen)['settings menu']).toBe('Audio | Untertitel | QualitätAuto | Kapitel | Geschwindigkeit(Normal) | Tastenkürzel')
  }, 60_000)

  it.each([
    ['ar', 'الصوت | الترجمة | الجودةAuto | الفصول | سرعة التشغيل(عادية) | اختصارات لوحة المفاتيح'],
    ['he', 'שמע | כתוביות | איכותAuto | תתי-פרקים | מהירות הפעלה(רגילה) | קיצורי מקלדת'],
  ])('shows every label in %s', async (language, settings) => {
    const player = await mount({ language })
    await translated(player.root)
    const seen = await walk(player)
    expect(Object.fromEntries(seen)['settings menu']).toBe(settings)
    // these three are numbers alone
    expect(unchanged(seen).filter((where) => !['volume-slider tooltip', 'speed presets', 'speed readout'].includes(where))).toEqual([])
  }, 60_000)

  it('names a file\'s tracks in it, again when it comes after they were named', async () => {
    const { root, rerender } = await mountFile()
    button(root, 'subtitles').click()
    await expect.poll(() => fileTracks(root), { timeout: 5_000 }).toEqual(['English (Signs & Songs)', 'English (Full Subtitles)', 'Japanese'])
    await rerender('fr')
    await expect.poll(() => fileTracks(root), { timeout: 10_000 }).toEqual(['anglais (Signs & Songs)', 'anglais (Full Subtitles)', 'japonais'])
    expect(rows(root, 'track-list').slice(0, 2)).toEqual(['Sous-titres', 'Désactivés'])
  }, 60_000)

  it('it has no catalogue for names a file\'s tracks in it, the labels in English', async () => {
    const { root } = await mountFile('da')
    button(root, 'subtitles').click()
    const named = new Intl.DisplayNames(['da'], { type: 'language' })
    await expect.poll(() => fileTracks(root), { timeout: 5_000 }).toEqual([`${named.of('en')} (Signs & Songs)`, `${named.of('en')} (Full Subtitles)`, named.of('ja')])
    expect(rows(root, 'track-list').slice(0, 2)).toEqual(['Subtitles', 'Disable'])
  }, 60_000)

  it('it has no catalogue for writes the numbers as the tag writes them, the labels in English', async () => {
    const { root } = await mount({ language: 'en-DE' })
    button(root, 'settings').click()
    await settle()
    setting(root, 'Playback speed').click()
    await settle()
    expect(root.querySelector('.playback-rate .back')!.textContent).toBe('Playback speed')
    expect([...root.querySelectorAll('.playback-rate .options > div')].map((preset) => preset.textContent?.trim())).toEqual(['0,5x', '1x', '1,5x', '2x', '2,5x', '3x', '3,5x', '4x'])
    button(root, 'settings').click()
    expect(await tooltip(root, 'volume-slider')).toBe(new Intl.NumberFormat('en-DE', { style: 'percent' }).format(1))
  }, 30_000)

  it('of a region is shown in its language\'s catalogue, with numbers as the region writes them', async () => {
    const { root } = await mount({ language: 'es-AR' })
    await translated(root)
    expect(button(root, 'play').getAttribute('aria-label')).toBe('Reproducir')
    button(root, 'settings').click()
    await settle()
    setting(root, 'Playback speed').click()
    await settle()
    // es-419 itself writes 0.5
    expect([...root.querySelectorAll('.playback-rate .options > div')].map((preset) => preset.textContent?.trim())).toEqual(['0,5x', '1x', '1,5x', '2x', '2,5x', '3x', '3,5x', '4x'])
  }, 30_000)

  it('of a region with digits of its own is shown with 0 to 9', async () => {
    const { root } = await mount({ language: 'ar-EG' })
    await translated(root)
    store.set!({ playbackErrors: ERRORS })
    button(root, 'settings').click()
    await settle()
    setting(root, 'Playback speed').click()
    await settle()
    expect([...root.querySelectorAll('.playback-rate .options > div')].map((preset) => preset.textContent?.trim()).join(' ')).toMatch(/^0.5x 1x /)
    button(root, 'errors').click()
    await settle()
    expect(root.querySelector('.error-list .when')!.textContent).toMatch(/\d:49:24/)
  }, 30_000)
})

/** Whether a menu row's label comes within 4 px of the value, the switch or the button after it. */
const touches = (row: Element) => {
  if (!row.firstElementChild) return false
  const label = document.createRange()
  label.selectNodeContents(row.firstElementChild)
  const next = row.querySelector('.secondary, .switch, .scale-row button')
  return !!next && next.getBoundingClientRect().left - label.getBoundingClientRect().right < 4
}

/** Each element of the chrome that leaves the player's box, scrolls its own text sideways or runs into its neighbour. */
const overflowing = (root: HTMLElement) => {
  const box = root.getBoundingClientRect()
  const outside = (element: Element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect()
    return left < box.left - 0.5 || right > box.right + 0.5 || top < box.top - 0.5 || bottom > box.bottom + 0.5
  }
  const scrolls = (element: Element) => element.scrollWidth > element.clientWidth + 1
  const breaks = (element: Element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    return new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size > 1
  }
  const named = (element: Element) => `${element.className || element.tagName} "${element.textContent}"`
  const bar = root.querySelector('.control-bar .actions')!
  return [
    ...scrolls(bar) ? [`the bar's row: ${named(bar)}`] : [],
    // a menu scrolls what does not fit in it
    ...[...root.querySelectorAll('.control-bar button:not(.popover *), .popover, .skip-chapter, [role="tooltip"]')].filter(outside).map((element) => `outside the player: ${named(element)}`),
    ...[...root.querySelectorAll('.popover > div')].filter(scrolls).map((element) => `scrolls: ${named(element)}`),
    ...[...root.querySelectorAll('.sub-reset-btn')].filter(breaks).map((element) => `breaks: ${named(element)}`),
    ...[...root.querySelectorAll('.popover > div:not(.back, .setting-section, .moment)')].filter(touches).map((element) => `touches its value: ${named(element)}`),
  ]
}

/** The player the way a right to left host mounts it: the chrome stays left to right, the page around it does not. */
const inLeftToRight = () => {
  const container = document.createElement('div')
  container.dir = 'ltr'
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  return { container }
}

describe('a right to left language in a left to right player', () => {
  it.each([['ar', 'تشغيل'], ['he', 'הפעלה']])('%s keeps a tooltip\'s key hint after its label, at the left', async (language, label) => {
    const { root } = await mount({ language })
    await tooltip(root, 'play', () => {
      const shown = root.querySelector('[role="tooltip"][id="play"]')!
      expect(shown.textContent).toContain(label)
      expect(leftOf(shown, '(k)')).toBeLessThan(leftOf(shown, label))
    })
  })

  it('the control: an English tooltip keeps its hint at the right', async () => {
    const { root } = await mount({ language: 'en' })
    await tooltip(root, 'play', () => {
      const shown = root.querySelector('[role="tooltip"][id="play"]')!
      expect(leftOf(shown, '(k)')).toBeGreaterThan(leftOf(shown, 'Play'))
    })
  })

  it.each([
    ['الحلقة 1', 'Night Bus'],
    ['פרק 1', 'Night Bus'],
  ])('a title in %s starts at the right, its Latin part after it', async (word, name) => {
    const title = `${word} - \u2068${name}\u2069`
    const screen = await render(<MediaPlayer media={createFakeRemoteMedia({ duration: DURATION })} title={title} />, inLeftToRight())
    await expect.poll(() => !!screen.container.querySelector('.title')).toBe(true)
    const shown = screen.container.querySelector('.title')!
    expect(leftOf(shown, word)).toBeGreaterThan(leftOf(shown, name))
  })

  it('an error\'s sentence reads from the right, its Latin word after it', async () => {
    const { root } = await mount({ language: 'ar' })
    store.set!({ playbackError: labelledError(LABELS.sourceNeverOpened) })
    const shown = () => [...root.querySelectorAll('div')].find((element) => !element.children.length && element.textContent?.includes('MediaSource'))
    await expect.poll(() => !!shown()).toBe(true)
    expect(leftOf(shown()!, 'لم')).toBeGreaterThan(leftOf(shown()!, 'MediaSource'))
  })

  it('a refused switch ends its sentence at the left', async () => {
    const { root } = await mount({ language: 'ar' })
    button(root, 'subtitles').click()
    await settle()
    row(root, 'track-list', 1).click()
    await expect.poll(() => !!root.querySelector('.track-list .failed'), { timeout: 5_000 }).toBe(true)
    const line = root.querySelector('.track-list .failed')!
    expect(leftOf(line, '.')).toBeLessThan(leftOf(line, 'أخرى'))
  })
})

describe('the menus in a right to left language', () => {
  it.each([['ar', 'في'], ['he', 'לשנייה']])('%s reads the frame rate from its number, at the right', async (language, word) => {
    const { root } = await mount({ language })
    await translated(root)
    store.set!({ details: DETAILS, frameRate: 25 })
    button(root, 'settings').click()
    await expect.poll(() => rows(root, 'menu').length).toBeGreaterThan(3)
    row(root, 'menu', rows(root, 'menu').length - 1).click()
    const rate = () => [...root.querySelectorAll('.popover .secondary')].find((value) => value.textContent!.includes(word))
    await expect.poll(rate).toBeTruthy()
    expect(leftOf(rate()!, new Intl.NumberFormat(language).format(25))).toBeGreaterThan(leftOf(rate()!, word))
  })

  it.each([['ar', 'دقيقة'], ['he', 'דקות']])('%s reads the times of the sleep timer and of an error from their numbers, at the right', async (language, minutes) => {
    const { root } = await mount({ language })
    await translated(root)
    const words = await CATALOGUES[`../../../src/lib/locales/${language}.json`]!()
    store.set!({ sleepTimer: { value: null, setValue: nothing }, playbackErrors: ERRORS })
    button(root, 'settings').click()
    await settle()
    const opens = [...root.querySelectorAll<HTMLElement>('.popover.menu > div')].find((row) => row.firstElementChild!.textContent === words[LABELS.sleepTimer])!
    opens.click()
    await settle()
    const quarter = [...root.querySelectorAll('.track-label')].find((label) => label.textContent!.includes('15'))!
    expect(leftOf(quarter, '15')).toBeGreaterThan(leftOf(quarter, minutes))
    // the row begins where every other does
    expect(leftOf(quarter, minutes) - quarter.getBoundingClientRect().left).toBeLessThan(2)

    button(root, 'errors').click()
    await settle()
    const when = root.querySelector('.error-list .when')!
    expect(leftOf(when, ':49:24')).toBeGreaterThan(leftOf(when, '13:39'))
  })
})

/** The pages of the settings menu, by the label of the row that opens each. A page added here is looked at in every language. */
const PAGES = [
  LABELS.audio, LABELS.subtitles, LABELS.quality, LABELS.chapters, LABELS.playbackSpeed, LABELS.sleepTimer, LABELS.picture, LABELS.sound,
  LABELS.soundOutput, LABELS.keyboardShortcuts, LABELS.details,
]

const nothing = () => {}
/** The subtitle settings with every row and button they can have. */
const SUBTITLE_SETTINGS: SubtitleSettingsControl = {
  offset: -0.5, setOffset: nothing, simpleMode: true, simpleModeAvailable: true, setSimpleMode: nothing,
  renderHeight: 0, setRenderHeight: nothing, fontPreset: 'none', setFontPreset: nothing,
  fontScale: 1.5, setFontScale: nothing,
  backgroundOpacity: 0.75, setBackgroundOpacity: nothing, position: { x: 50, y: 50 }, resetPosition: nothing,
}

// fetched only when asked for, since a test above looks for a catalogue fetched by a player that needs none
const CATALOGUES = import.meta.glob<Record<string, string>>('../../../src/lib/locales/*.json', { import: 'default' })

describe('at a phone\'s width', () => {
  /** Goes through what the chrome can show, and keeps what does not fit in it. */
  const goThrough = async ({ language, root, media, set }: { language: string } & Awaited<ReturnType<typeof mount>>) => {
    if (language !== 'en') await translated(root)
    const words = await CATALOGUES[`../../../src/lib/locales/${language}.json`]?.()
    const found: string[] = []
    const look = (state: string) => found.push(...overflowing(root).map((problem) => `${language}, ${state}: ${problem}`))
    look('at rest')
    for (const id of ['play', 'sound', 'source-switch', 'subtitles', 'settings', 'full-screen']) await tooltip(root, id, () => look(`${id} tooltip`))
    set({
      volumeNormalizer: { enabled: true, available: false, setEnabled: nothing },
      autoplayNext: { enabled: true, setEnabled: nothing },
      ambientMode: { enabled: true, setEnabled: nothing },
      details: DETAILS,
      frameRate: 24_000 / 1001,
      subtitleSettings: SUBTITLE_SETTINGS,
      sleepTimer: { value: 'episode', setValue: nothing },
      picture: { turn: 270, mirror: true, fill: false, rotate: nothing, toggleMirror: nothing, setFill: nothing, reset: nothing },
      soundPresets: { chosen: 'clearerVoices', choose: nothing },
      soundOutput: { chosen: null, outputs: [], find: async () => {}, choose: async () => {} },
    })
    button(root, 'settings').click()
    await settle()
    look('settings menu')
    const opens = (label: string) =>
      [...root.querySelectorAll<HTMLElement>('.popover.menu > div')].find((row) => row.firstElementChild!.textContent === (words?.[label] ?? label))!
    for (const label of PAGES) {
      opens(label).click()
      await settle()
      look(`${label} page`)
      root.querySelector<HTMLElement>('.popover .back')!.click()
      await settle()
    }
    button(root, 'settings').click()
    button(root, 'subtitles').click()
    await settle()
    look('subtitles menu')
    await openLines(root, () => look('subtitle settings menu'))
    look('lines menu')
    button(root, 'subtitles').click()
    // enough rows to reach the panel's cap
    set({ playbackErrors: [...ERRORS, ...ERRORS, ...ERRORS] })
    await expect.poll(() => !!button(root, 'errors'), { timeout: 5_000 }).toBe(true)
    button(root, 'errors').click()
    await settle()
    look('errors panel')
    button(root, 'errors').click()
    for (const time of [15, 75]) {
      media.advanceTo(time)
      await expect.poll(() => getComputedStyle(root.querySelector('button.skip-chapter') ?? document.body).visibility, { timeout: 5_000 }).toBe('visible')
      look(`skip offer at ${time}`)
    }
    return { root, found, look, opens }
  }

  it('keeps the bar, its menus, its tooltips, the errors and the skip offer inside the player in every language', async () => {
    const languages = ['en', ...LANGUAGES]
    // one player below the other, all gone through at the same time, since that is mostly waiting
    await page.viewport(390, 220 * languages.length)
    try {
      const players = []
      for (const language of languages) players.push({ language, ...await mount({ language, width: 390, height: 220, episodeNavigation: true, sourceSwitch: true }) })
      const all = await Promise.all(players.map((player) => goThrough(player).catch((cause) => { throw new Error(player.language, { cause }) })))
      // one after the other, since the field for a name takes the focus, which closes every other menu
      for (const { root, look, opens } of all) {
        button(root, 'settings').click()
        await settle()
        opens(LABELS.chapters).click()
        await settle()
        root.querySelector<HTMLElement>('.moment button')!.click()
        await settle()
        look('renaming a moment')
      }
      expect(all.flatMap(({ found }) => found)).toEqual([])
    } finally {
      await page.viewport(1280, 720)
    }
  }, 60_000)
})
