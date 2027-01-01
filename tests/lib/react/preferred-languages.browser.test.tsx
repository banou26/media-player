import type { ComponentProps } from 'react'
import type { DelegatedTracks } from '../../../src/lib/react/media'

import { describe, expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'
import { createFakeRemoteMedia } from './remote-media.fixture'
import { readSurface } from './subtitle-surface.fixture'

/**
 * Audio in English, a Japanese commentary and Japanese; subtitles in English signs and songs (a red block), full
 * English (green) and Japanese (blue). See ensureLanguagesFixture in scripts/fixture.mjs.
 */
const FIXTURE = '/languages.mkv'
/** The same streams over seven seconds, plus a white subtitle track tagged und and titled SDH. */
const UND_FIXTURE = '/languages-und.mkv'
/**
 * The same streams over eight seconds, untitled, told apart by what the file marks them as: audio in English, a
 * commentary and a description, then Japanese, the default; subtitles all in English, forced (red), for the hard of
 * hearing (green), then the default (blue).
 */
const MARKED_FIXTURE = '/marked-tracks.mkv'
/** How long the player says each of them is. */
const LENGTHS = { [FIXTURE]: /\/ 0:06$/, [UND_FIXTURE]: /\/ 0:07$/, [MARKED_FIXTURE]: /\/ 0:08$/ }

const sized = () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  return { container }
}

const httpSource = async (fixture = FIXTURE) => {
  const head = await fetch(fixture, { method: 'HEAD' })
  const size = Number(head.headers.get('content-length'))
  if (!head.ok || !size) throw new Error('run `node scripts/fixture.mjs` to generate the test media')
  return {
    size,
    read: async (offset: number, length: number) => {
      const end = Math.min(offset + length, size) - 1
      if (end < offset) return new ArrayBuffer(0)
      const res = await fetch(fixture, { headers: { range: `bytes=${offset}-${end}` } })
      return res.arrayBuffer()
    },
  }
}

type Local = Partial<ComponentProps<typeof MediaPlayer>>

const click = (element: Element | null | undefined) => {
  if (!element) throw new Error('nothing to click')
  ;(element as HTMLElement).click()
}

const rowsOf = (root: Element) => [...root.querySelectorAll('.track-list > div')].map((row) => row.textContent ?? '')
const trackLabelOf = (row: Element) => row.querySelector('.track-label')?.textContent ?? row.textContent?.replace('✓', '') ?? ''
const ticked = (root: Element) => {
  const active = [...root.querySelectorAll('.track-list > div')].find((row) => row.textContent?.endsWith('✓'))
  return active ? trackLabelOf(active) : undefined
}
const row = (root: Element, label: string) =>
  [...root.querySelectorAll('.track-list > div')].find((element) => trackLabelOf(element) === label)

/** The subtitle track drawn, by the colour of its block. */
const colour = (root: Element) => {
  const surface = root.querySelector('canvas')
  const read = surface && readSurface(surface)
  if (!read) return null
  const counts = { red: 0, green: 0, blue: 0 }
  for (let index = 0; index < read.data.length; index += 4) {
    if (read.data[index + 3]! <= 16) continue
    const [r, g, b] = [read.data[index]!, read.data[index + 1]!, read.data[index + 2]!]
    if (r > 200 && g < 60 && b < 60) counts.red++
    else if (g > 200 && r < 60 && b < 60) counts.green++
    else if (b > 200 && r < 60 && g < 60) counts.blue++
  }
  const [name, count] = Object.entries(counts).sort(([, a], [, b]) => b - a)[0]!
  return count > 100 ? name : null
}

// a menu closes on a pointerdown outside it, which `click()` does not send
const closeMenus = async (root: Element) => {
  document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  await expect.poll(() => !root.querySelector('.popover'), { timeout: 5_000 }).toBe(true)
}

const openSubtitles = async (root: Element) => {
  await expect.poll(() => !!root.querySelector('button.subtitles'), { timeout: 30_000 }).toBe(true)
  await closeMenus(root)
  click(root.querySelector('button.subtitles'))
  await expect.poll(() => rowsOf(root).length, { timeout: 5_000 }).toBeGreaterThan(3)
}

const openAudio = async (root: Element) => {
  await closeMenus(root)
  click(root.querySelector('button.settings'))
  const audioRow = () => [...root.querySelectorAll('.popover.menu > div')].find((element) => element.textContent === 'Audio')
  await expect.poll(() => !!audioRow(), { timeout: 5_000 }).toBe(true)
  click(audioRow())
  await expect.poll(() => rowsOf(root).length, { timeout: 5_000 }).toBeGreaterThan(2)
}

const mount = async (props: Local, fixture: keyof typeof LENGTHS = FIXTURE) => {
  const screen = await render(<MediaPlayer {...await httpSource(fixture)} {...playerAssets} {...props} />, sized())
  await expect.element(screen.getByText(LENGTHS[fixture]), { timeout: 30_000 }).toBeInTheDocument()
  return screen.container
}

describe('preferred languages, on a file the player plays', () => {
  it('starts on the full track in each preferred language', async () => {
    const root = await mount({ preferredAudioLanguage: 'Japanese', preferredSubtitleLanguage: 'en' })
    await openSubtitles(root)
    expect(ticked(root)).toBe('English (Full Subtitles)')
    await expect.poll(() => colour(root), { timeout: 10_000 }).toBe('green')
    await openAudio(root)
    expect(ticked(root)).toBe('Japanese')
  })

  it('starts with subtitles off when that is the preference', async () => {
    const root = await mount({ preferredSubtitleLanguage: null })
    await openSubtitles(root)
    expect(ticked(root)).toBe('Disable')
    // the renderer has to be told: it starts on the file's default by itself
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect(colour(root)).toBeNull()
  })

  it('starts on the first full tracks when the file has nothing in the preferred languages', async () => {
    const root = await mount({ preferredAudioLanguage: 'fr', preferredSubtitleLanguage: 'fr' })
    await openSubtitles(root)
    expect(ticked(root)).toBe('English (Full Subtitles)')
    await expect.poll(() => colour(root), { timeout: 10_000 }).toBe('green')
    await openAudio(root)
    expect(ticked(root)).toBe('English')
  })

  it('reports a pick by its language, and keeps the pick for the file when the audio is switched', async () => {
    const audio: string[] = []
    const subtitles: (string | null)[] = []
    const root = await mount({
      preferredSubtitleLanguage: 'en',
      onPreferredAudioLanguageChange: (language) => { audio.push(language) },
      onPreferredSubtitleLanguageChange: (language) => { subtitles.push(language) },
    })
    await openSubtitles(root)
    click(row(root, 'Disable'))
    await openSubtitles(root)
    click(row(root, 'Japanese'))
    await expect.poll(() => colour(root), { timeout: 10_000 }).toBe('blue')
    expect(subtitles).toEqual([null, 'jpn'])

    await openAudio(root)
    click(row(root, 'Japanese (Commentary)'))
    expect(audio).toEqual(['jpn'])
    // the switch rebuilds the pipeline, whose renderer starts on the file's default again
    await expect.element(root.querySelector('video')!, { timeout: 30_000 }).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 3_000))
    await openSubtitles(root)
    expect(ticked(root)).toBe('Japanese')
    await expect.poll(() => colour(root), { timeout: 10_000 }).toBe('blue')
  })
  it('keeps a pick for its own file, so the next file starts in the preferred languages', async () => {
    const preferences = { preferredAudioLanguage: 'Japanese', preferredSubtitleLanguage: 'en' }
    const screen = await render(<MediaPlayer {...await httpSource()} {...playerAssets} {...preferences} />, sized())
    await expect.element(screen.getByText(LENGTHS[FIXTURE]), { timeout: 30_000 }).toBeInTheDocument()
    const root = screen.container
    await openSubtitles(root)
    click(row(root, 'Japanese'))
    await expect.poll(() => colour(root), { timeout: 10_000 }).toBe('blue')
    await openAudio(root)
    click(row(root, 'English'))
    await new Promise((resolve) => setTimeout(resolve, 3_000))
    await openAudio(root)
    expect(ticked(root)).toBe('English')

    const next = await httpSource(UND_FIXTURE)
    await screen.rerender(<MediaPlayer {...next} {...playerAssets} {...preferences} />)
    await expect.element(screen.getByText(LENGTHS[UND_FIXTURE]), { timeout: 30_000 }).toBeInTheDocument()
    await openAudio(root)
    await expect.poll(() => ticked(root), { timeout: 10_000 }).toBe('Japanese')
    await openSubtitles(root)
    expect(ticked(root)).toBe('English (Full Subtitles)')
    await expect.poll(() => colour(root), { timeout: 10_000 }).toBe('green')
  })

  it('reports a track that names no language only when it turns subtitles on', async () => {
    const subtitles: (string | null)[] = []
    const root = await mount({
      preferredSubtitleLanguage: null,
      onPreferredSubtitleLanguageChange: (language) => { subtitles.push(language) },
    }, UND_FIXTURE)
    await openSubtitles(root)
    expect(ticked(root)).toBe('Disable')
    click(row(root, 'SDH'))
    await openSubtitles(root)
    click(row(root, 'English (Full Subtitles)'))
    // from a language, a pick that names none keeps the saved one
    await openSubtitles(root)
    click(row(root, 'SDH'))
    expect(subtitles).toEqual(['SDH', 'eng'])
  })

  it('starts on the track titled as a preference that names no language', async () => {
    const root = await mount({ preferredSubtitleLanguage: 'SDH' }, UND_FIXTURE)
    await openSubtitles(root)
    expect(ticked(root)).toBe('SDH')
  })
})

describe('a file that marks its tracks', () => {
  it('starts on the ones marked as default without a preference', async () => {
    const root = await mount({}, MARKED_FIXTURE)
    await expect.poll(() => colour(root), { timeout: 10_000 }).toBe('blue')
    await openAudio(root)
    expect(ticked(root)).toBe('Japanese')
  })

  it('starts on the full track in each preferred language, else on its default', async () => {
    const root = await mount({ preferredAudioLanguage: 'en', preferredSubtitleLanguage: 'en' }, MARKED_FIXTURE)
    await expect.poll(() => colour(root), { timeout: 10_000 }).toBe('blue')
    await openAudio(root)
    expect(ticked(root)).toBe('Japanese')
  })

  it('tells the tracks of one language apart by the marks in its menus', async () => {
    const names = (root: Element) => [...root.querySelectorAll('.track-list > div:not(.track-footer-action) .track-label')].map(({ textContent }) => textContent)
    const root = await mount({}, MARKED_FIXTURE)
    await openSubtitles(root)
    expect(names(root)).toEqual(['Disable', 'English (Forced)', 'English (SDH)', 'English'])
    await openAudio(root)
    expect(names(root)).toEqual(['English (Commentary)', 'English (Audio description)', 'Japanese'])
  })
})

describe('the viewer\'s own language, on a file the player plays', () => {
  const english = { preferredAudioLanguage: 'en', preferredSubtitleLanguage: 'en', alwaysShowSubtitles: false }

  it('starts on audio in it with subtitles off', async () => {
    const root = await mount(english)
    await openSubtitles(root)
    expect(ticked(root)).toBe('Disable')
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect(colour(root)).toBeNull()
    await openAudio(root)
    expect(ticked(root)).toBe('English')
  })

  it('starts on its subtitles too when they are always shown', async () => {
    const root = await mount({ ...english, alwaysShowSubtitles: true })
    await openSubtitles(root)
    expect(ticked(root)).toBe('English (Full Subtitles)')
    await expect.poll(() => colour(root), { timeout: 10_000 }).toBe('green')
  })

  it('starts on the original, past a first track that is a dub, with subtitles in it', async () => {
    const root = await mount({ originalLanguage: 'ja', preferredSubtitleLanguage: 'en', alwaysShowSubtitles: false })
    await openSubtitles(root)
    expect(ticked(root)).toBe('English (Full Subtitles)')
    await expect.poll(() => colour(root), { timeout: 10_000 }).toBe('green')
    await openAudio(root)
    expect(ticked(root)).toBe('Japanese')
  })

  it('shows its subtitles once the viewer switches to audio in another language', async () => {
    const root = await mount(english)
    await openAudio(root)
    click(row(root, 'Japanese'))
    await new Promise((resolve) => setTimeout(resolve, 3_000))
    await openSubtitles(root)
    await expect.poll(() => ticked(root), { timeout: 10_000 }).toBe('English (Full Subtitles)')
    await expect.poll(() => colour(root), { timeout: 10_000 }).toBe('green')
  })

  it('reports subtitles picked in the language the audio plays in as always shown', async () => {
    const always: boolean[] = []
    const root = await mount({ ...english, onAlwaysShowSubtitlesChange: (on) => { always.push(on) } })
    await openSubtitles(root)
    click(row(root, 'Japanese'))
    await expect.poll(() => colour(root), { timeout: 10_000 }).toBe('blue')
    expect(always).toEqual([])
    await openSubtitles(root)
    click(row(root, 'English (Full Subtitles)'))
    expect(always).toEqual([true])
  })
})

describe('preferred languages, on a media the player does not own', () => {
  const tracks = (select: DelegatedTracks['selection']['select'], offLabel?: string): DelegatedTracks => ({
    selection: {
      options: [{ id: 'a', label: 'English' }, { id: 'b', label: 'Español (América Latina)' }, { id: 'c', label: 'SDH' }],
      selectedId: 'a',
      offLabel,
      select,
    },
  })

  it('reports a pick by its label once the source has switched, and a failed switch not at all', async () => {
    const subtitles: (string | null)[] = []
    const audio: string[] = []
    let settle = () => {}
    let fail = () => {}
    const screen = await render(
      <MediaPlayer
        media={createFakeRemoteMedia()}
        subtitles={tracks((id) => id === 'c' ? undefined : new Promise<void>((resolve, reject) => { settle = resolve; fail = () => reject(new Error('refused')) }), 'Off')}
        audioTracks={tracks(() => {})}
        onPreferredSubtitleLanguageChange={(language) => { subtitles.push(language) }}
        onPreferredAudioLanguageChange={(language) => { audio.push(language) }}
      />,
      sized(),
    )
    const root = screen.container
    await openSubtitles(root)
    click(row(root, 'Español (América Latina)'))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(subtitles).toEqual([])
    settle()
    await expect.poll(() => subtitles, { timeout: 2_000 }).toEqual(['Español (América Latina)'])
    await expect.poll(() => !root.querySelector('.track-list'), { timeout: 2_000 }).toBe(true)

    await openSubtitles(root)
    click(row(root, 'Off'))
    fail()
    await expect.poll(() => !!root.querySelector('.track-list .failed'), { timeout: 2_000 }).toBe(true)
    // with subtitles on, a label that names no language keeps the saved one
    click(row(root, 'SDH'))
    await expect.poll(() => !root.querySelector('.track-list'), { timeout: 2_000 }).toBe(true)
    expect(subtitles).toEqual(['Español (América Latina)'])

    await openAudio(root)
    click(row(root, 'Español (América Latina)'))
    await expect.poll(() => audio, { timeout: 2_000 }).toEqual(['Español (América Latina)'])
  })

  it('reports subtitles picked in the language of the audio selected as always shown', async () => {
    const always: boolean[] = []
    const screen = await render(
      <MediaPlayer
        media={createFakeRemoteMedia()}
        subtitles={tracks(() => {}, 'Off')}
        audioTracks={tracks(() => {})}
        onAlwaysShowSubtitlesChange={(on) => { always.push(on) }}
      />,
      sized(),
    )
    const root = screen.container
    await openSubtitles(root)
    click(row(root, 'Español (América Latina)'))
    await expect.poll(() => !root.querySelector('.track-list'), { timeout: 2_000 }).toBe(true)
    expect(always).toEqual([])
    await openSubtitles(root)
    click(row(root, 'English'))
    await expect.poll(() => always, { timeout: 2_000 }).toEqual([true])
  })

  it('reports subtitles turned off, a label naming no language that turns them on, and audio once it has switched', async () => {
    const subtitles: (string | null)[] = []
    const audio: string[] = []
    let settle = () => {}
    const media = createFakeRemoteMedia()
    const player = (selectedId: string | null) => (
      <MediaPlayer
        media={media}
        subtitles={{ selection: { ...tracks(() => Promise.resolve(), 'Off').selection, selectedId } }}
        audioTracks={tracks(() => new Promise<void>((resolve) => { settle = resolve }))}
        onPreferredSubtitleLanguageChange={(language) => { subtitles.push(language) }}
        onPreferredAudioLanguageChange={(language) => { audio.push(language) }}
      />
    )
    const screen = await render(player('a'), sized())
    const root = screen.container
    await openSubtitles(root)
    click(row(root, 'Off'))
    await expect.poll(() => subtitles, { timeout: 2_000 }).toEqual([null])

    // the host hands a new selection once its source has switched
    await screen.rerender(player(null))
    await openSubtitles(root)
    click(row(root, 'SDH'))
    await expect.poll(() => subtitles, { timeout: 2_000 }).toEqual([null, 'SDH'])

    await openAudio(root)
    click(row(root, 'Español (América Latina)'))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(audio).toEqual([])
    settle()
    await expect.poll(() => audio, { timeout: 2_000 }).toEqual(['Español (América Latina)'])
  })
})
