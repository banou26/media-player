import type { PlayerSettings } from '../../../src/lib/react/settings'

import { userEvent } from 'vite-plus/test/browser'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import { canDeband } from '../../../src/lib'
import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'
import { createFakeRemoteMedia } from './remote-media.fixture'

const added: Element[] = []
afterEach(() => { for (const element of added.splice(0)) element.remove() })

const box = () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  added.push(container)
  return { container }
}
const subtitles = [{ id: 'en', language: 'en', label: 'English', format: 'srt' as const, content: '1\n00:00:01,000 --> 00:00:20,000\nA line\n' }]
const press = async (root: Element, selector: string, text?: string) => {
  const find = () => [...root.querySelectorAll<HTMLElement>(selector)].find((element) => !text || element.textContent?.startsWith(text))
  await expect.poll(() => !!find(), { timeout: 5_000 }).toBe(true)
  find()!.click()
}
const switches = (root: Element) =>
  Object.fromEntries([...root.querySelectorAll('.popover [role=switch]')].map((row) => [row.textContent, row.getAttribute('aria-checked')]))

describe('settings an app keeps for the viewer', () => {
  it('win over what the app asks for, and each change is reported on its own', async () => {
    const changes: PlayerSettings[] = []
    const own: boolean[] = []
    const size = Number((await fetch('/languages.mkv', { method: 'HEAD' })).headers.get('content-length'))
    const read = async (offset: number, length: number) =>
      (await fetch('/languages.mkv', { headers: { range: `bytes=${offset}-${Math.min(offset + length, size) - 1}` } })).arrayBuffer()
    const { container: root } = await render(
      <MediaPlayer
        {...playerAssets} read={read} size={size}
        ambientMode={{ enabled: true, spread: 80 }} normalizeVolume autoplayNext
        onNormalizeVolumeChange={(on) => own.push(on)}
        settings={{ normalizeVolume: false, ambientMode: false }}
        onSettingsChange={(change) => changes.push(change)}
      />,
      box(),
    )
    await press(root, 'button.settings')
    const deband = canDeband() ? { Deband: 'false' } : {}
    await expect.poll(() => switches(root), { timeout: 20_000 })
      .toEqual({ 'Autoplay next episode': 'true', ...deband, 'Normalize volume': 'false', 'Ambient mode': 'false' })
    await press(root, '.popover [role=switch]', 'Normalize volume')
    await press(root, '.popover [role=switch]', 'Autoplay next episode')
    await expect.poll(() => switches(root)).toEqual({ 'Autoplay next episode': 'false', ...deband, 'Normalize volume': 'true', 'Ambient mode': 'false' })
    expect(changes).toEqual([{ normalizeVolume: true }, { autoplayNext: false }])
    expect(own).toEqual([true])
  }, 30_000)

  it('show subtitles the way the viewer left them, but never with another file\'s timing', async () => {
    const changes: PlayerSettings[] = []
    const media = createFakeRemoteMedia()
    const player = (settings: PlayerSettings) => (
      <MediaPlayer media={media} externalSubtitles={subtitles} settings={settings} onSettingsChange={(change) => changes.push(change)} />
    )
    const { container: root, rerender } = await render(player({ subtitleSize: 1.5, subtitleBackground: 0.25, subtitlePosition: { x: 0.5, y: 0 } }), box())
    await press(root, 'button.subtitles')
    await press(root, '.track-list > div', 'English')
    media.advanceTo(2)
    const cues = () => root.querySelector<HTMLElement>('.subtitle-cues-box')
    const look = () => ['--mp-sub-scale', '--mp-sub-bg-opacity'].map((name) => cues()?.style.getPropertyValue(name))
    await expect.poll(look, { timeout: 5_000 }).toEqual(['1.5', '0.25'])
    expect(cues()!.getBoundingClientRect().top).toBeLessThan(root.getBoundingClientRect().top + 200)
    changes.length = 0

    await press(root, 'button.subtitles')
    await press(root, '.subtitle-options-btn')
    await press(root, '.sub-pill', '+0.5s')
    await press(root, '.sub-pill', '100%')
    await press(root, '.popover > div', 'Reset position')
    expect(changes).toEqual([{ subtitleBackground: 1 }, { subtitlePosition: null }])

    // out of range, as a damaged file could have it
    await rerender(player({ subtitleSize: 40, subtitleBackground: 1, subtitlePosition: null }))
    await expect.poll(look).toEqual(['2', '1'])
  })

  it('start a media at the kept volume, and report the volume only when the viewer sets it', async () => {
    const changes: PlayerSettings[] = []
    const media = createFakeRemoteMedia()
    const player = (settings: PlayerSettings) => <MediaPlayer media={media} settings={settings} onSettingsChange={(change) => changes.push(change)} />
    const { container: root, rerender } = await render(player({ volume: 0.25, muted: true }), box())
    await expect.poll(() => [media.volume, media.muted], { timeout: 5_000 }).toEqual([0.25, true])

    // an app, an embedder, or another tab whose choice arrives while this one plays
    media.volume = 0.4
    media.dispatchEvent(new Event('volumechange'))
    await rerender(player({ volume: 0.9, muted: true }))
    expect(media.volume).toBe(0.4)
    expect(changes).toEqual([])

    // the volume they hear is not theirs, so unmuting says nothing about it
    await userEvent.keyboard('m')
    expect(changes).toEqual([{ muted: false }])
    await userEvent.keyboard('{ArrowUp}')
    expect(changes).toEqual([{ muted: false }, { volume: media.volume }])
    expect(media.volume).toBeGreaterThan(0.4)
  })

  it('hear of the subtitles the viewer picks, not of those the app selects itself', async () => {
    const changes: PlayerSettings[] = []
    const languages: (string | null)[] = []
    const media = createFakeRemoteMedia()
    const { container: root } = await render(
      <MediaPlayer
        media={media} externalSubtitles={subtitles} externalSubtitleSelection={{ id: 'en', seq: 1 }}
        onPreferredSubtitleLanguageChange={(language) => languages.push(language)} onSettingsChange={(change) => changes.push(change)}
      />, box(),
    )
    await expect.poll(() => languages, { timeout: 5_000 }).toEqual(['en'])
    expect(changes).toEqual([])
    await press(root, 'button.subtitles')
    await press(root, '.track-list > div', 'Disable')
    await press(root, 'button.subtitles')
    await press(root, '.track-list > div', 'English')
    expect(changes).toEqual([{ subtitleLanguage: null }, { subtitleLanguage: 'en' }])
    expect(languages).toEqual(['en', null, 'en'])
  })

  it('go back to the app\'s own when they are taken away, as at a sign out', async () => {
    const media = createFakeRemoteMedia()
    const player = (settings: PlayerSettings) => <MediaPlayer media={media} externalSubtitles={subtitles} settings={settings} />
    const { container: root, rerender } = await render(player({ subtitleSize: 1.5, subtitlePosition: { x: 0.5, y: 0 } }), box())
    await press(root, 'button.subtitles')
    await press(root, '.track-list > div', 'English')
    media.advanceTo(2)
    const cues = () => root.querySelector<HTMLElement>('.subtitle-cues-box')
    const look = () => [cues()?.style.getPropertyValue('--mp-sub-scale'), cues()?.style.top]
    await expect.poll(look, { timeout: 5_000 }).toEqual(['1.5', '0%'])
    await rerender(player({}))
    await expect.poll(look).toEqual(['1', '100%'])
  })
})
