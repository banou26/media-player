import type { ComponentProps } from 'react'
import type { MediaDetails } from '../../../src/lib'
import type { SourceState } from '../../../src/lib/react/source-feature'

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import { playerAssets } from '../../../src/asset-urls'
import MediaPlayer from '../../../src/lib/react/video-player'
import { usePlayer } from '../../../src/lib/react/player'
import { createFakeRemoteMedia } from './remote-media.fixture'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
  vi.restoreAllMocks()
})

const bytesOf = async (fixture: string) => (await fetch(fixture)).arrayBuffer()
/** A file in memory, and how many times the player has read it. */
const open = async (source: string | ArrayBuffer) => {
  const bytes = typeof source === 'string' ? await bytesOf(source) : source
  const reads = { count: 0 }
  return {
    reads,
    file: {
      size: bytes.byteLength,
      read: async (offset: number, length: number) => {
        reads.count++
        return bytes.slice(offset, offset + length)
      },
      // the only reader left is playback
      thumbnailsEnabled: false,
      normalizeVolume: false,
      ...playerAssets,
    },
  }
}

const store: { set?: (state: Partial<SourceState>) => void } = {}
const Store = () => {
  store.set = usePlayer((state) => state.setSourceState)
  return null
}

const mount = async (props: ComponentProps<typeof MediaPlayer>) => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  const player = (props: ComponentProps<typeof MediaPlayer>) => <MediaPlayer {...props}><Store /></MediaPlayer>
  const screen = await render(player(props), { container })
  cleanups.push(() => container.remove())
  return { root: container, play: (props: ComponentProps<typeof MediaPlayer>) => screen.rerender(player(props)) }
}

const row = (root: Element, text: string) =>
  [...root.querySelectorAll<HTMLElement>('.popover > div')].find((element) => element.textContent?.startsWith(text))
const press = async (root: Element, text: string) => {
  await expect.poll(() => row(root, text), { timeout: 30_000 }).toBeTruthy()
  row(root, text)!.click()
}
const openSettings = (root: Element) => root.querySelector<HTMLElement>('button.settings')!.click()
const openDetails = async (root: Element) => {
  openSettings(root)
  await press(root, 'Details')
}
/** What the open page says, by the name of each row. */
const facts = (root: Element) =>
  Object.fromEntries([...root.querySelectorAll('.popover > div:not(.back)')].map((element) => [...element.children].map((cell) => cell.textContent)))

/** Makes the browser answer that the graphics card can, or cannot, take each picture. */
const graphicsCard = (powerEfficient: boolean) =>
  vi.spyOn(MediaCapabilities.prototype, 'decodingInfo').mockImplementation(async () =>
    ({ supported: true, smooth: true, powerEfficient, keySystemAccess: null }))

describe('the details of a file', () => {
  it('are the last row of the settings menu, and a page that says what the file holds', async () => {
    const asked = graphicsCard(true)
    const { root } = await mount((await open('/subtitle-scale.mkv')).file)
    openSettings(root)
    await expect.poll(() => root.querySelector('.popover.menu')?.lastElementChild?.textContent, { timeout: 30_000 }).toBe('Details')
    asked.mockClear()
    await press(root, 'Details')
    await expect.poll(() => facts(root)).toEqual({
      'Picture': '1920 × 1080',
      'Frame rate': '24 per second',
      'Video format': 'H.264',
      'Sound': 'AAC, mono',
      'Decoded by': 'graphics card',
    })
    expect(root.querySelector('.popover .back')?.textContent).toBe('Details')
    expect(asked.mock.calls.map(([{ video }]) => video)).toEqual([
      { contentType: 'video/mp4; codecs="avc1.640028"', width: 1920, height: 1080, framerate: 24, bitrate: expect.any(Number) },
    ])
  }, 60_000)

  it('read nothing from its source', async () => {
    const { file, reads } = await open('/subtitle-scale.mkv')
    const { root } = await mount(file)
    const video = root.querySelector('video')!
    // playback reads on by itself until it has the whole file
    await expect.poll(() => video.buffered.length ? video.buffered.end(0) : 0, { timeout: 30_000 }).toBeGreaterThan(5.9)
    const before = reads.count
    expect(before).toBeGreaterThan(0)
    await openDetails(root)
    await expect.poll(() => Object.keys(facts(root))).toEqual(['Picture', 'Frame rate', 'Video format', 'Sound', 'Decoded by'])
    expect(reads.count).toBe(before)
  }, 60_000)

  it('give a frame rate two decimals at most, as the viewer\'s language writes them', async () => {
    const { file } = await open('/frame-step.mkv')
    const { root, play } = await mount(file)
    await openDetails(root)
    await expect.poll(() => facts(root)['Frame rate']).toBe('23.98 per second')
    await play({ ...file, language: 'de' })
    await expect.poll(() => facts(root)['Bildrate'], { timeout: 10_000 }).toBe('23,98 pro Sekunde')
  }, 60_000)

  it('give no frame rate where the file names none, as a recording a browser made', async () => {
    const canvas = document.createElement('canvas')
    const picture = canvas.getContext('2d')!
    const recorder = new MediaRecorder(canvas.captureStream(), { mimeType: 'video/webm' })
    const recording = new Promise<Blob>((resolve) => { recorder.ondataavailable = ({ data }) => resolve(data) })
    recorder.start()
    // frames that come as they please, as those of a shared screen do
    for (let frame = 0; frame < 24; frame++) {
      picture.fillStyle = `hsl(${frame * 15} 100% 50%)`
      picture.fillRect(0, 0, canvas.width, canvas.height)
      await new Promise((resolve) => setTimeout(resolve, 20 + frame % 3 * 15))
    }
    recorder.stop()
    const { root } = await mount((await open(await (await recording).arrayBuffer())).file)
    await openDetails(root)
    await expect.poll(() => facts(root)['Decoded by']).toBe('processor')
    // Matroska counts in thousandths of a second, which is no rate. Firefox records at a steady one
    expect(facts(root)['Frame rate'] ?? '').not.toContain('1,000')
  }, 60_000)

  it('give the size of the picture as it is shown, also when a phone held upright filmed it', async () => {
    const bytes = await bytesOf('/test-video.mp4')
    // such a file holds its picture lying down, and has it turned by the matrix of its track
    const matrix = new TextDecoder('latin1').decode(bytes).indexOf('tkhd') + 44
    ;[0, 0x10000, 0, 0xffff0000, 0].forEach((value, index) => new DataView(bytes).setUint32(matrix + index * 4, value))
    const { root } = await mount((await open(bytes)).file)
    const video = root.querySelector('video')!
    // Safari leaves it to the player to turn it, so there the element has the size as it lies
    await expect.poll(() => video.videoWidth, { timeout: 30_000 }).toBeGreaterThan(0)
    await openDetails(root)
    await expect.poll(() => facts(root)['Picture']).toBe('240 × 320')
  }, 60_000)

  it('say HDR, and nothing of a sound the file has not', async () => {
    const { root } = await mount((await open('/software-hdr-pq.mkv')).file)
    await openDetails(root)
    await expect.poll(() => facts(root)['Decoded by']).toBeTruthy()
    expect(facts(root)).toMatchObject({ 'Picture': '320 × 180, HDR', 'Frame rate': '24 per second', 'Video format': 'H.264' })
    expect(facts(root)).not.toHaveProperty('Sound')
  }, 60_000)

  it('of one the player decodes itself name the processor, whatever the browser would say', async () => {
    graphicsCard(true)
    const { root } = await mount((await open('/software-mpeg4.mkv')).file)
    await openDetails(root)
    await expect.poll(() => facts(root)).toEqual({
      'Picture': '320 × 240',
      'Frame rate': '24 per second',
      'Video format': 'MPEG-4',
      'Sound': 'AAC, mono',
      'Decoded by': 'processor',
    })
    expect(root.querySelector('video')!.videoWidth).toBe(0)
  }, 60_000)

  it('are not offered for one that nothing here can decode, which says so and does not play', async () => {
    const { root } = await mount({ ...(await open('/software-rgb.mkv')).file, videoDecode: 'software', autoplay: true })
    const message = () => root.querySelector('[role=alert]')?.textContent
    await expect.poll(message, { timeout: 30_000 }).toBe('This browser cannot play the codecs in this file: H264')
    openSettings(root)
    await expect.poll(() => row(root, 'Playback speed')).toBeTruthy()
    expect(row(root, 'Details')).toBeUndefined()
    expect(root.querySelector('video')!.paused).toBe(true)
  }, 60_000)

  it('name the sound of the track playing, and follow a switch', async () => {
    const { root } = await mount({ ...(await open('/languages.mkv')).file, preferredAudioLanguage: 'ja' })
    await openDetails(root)
    // the third track, where the first is AAC
    await expect.poll(() => facts(root)['Sound']).toBe('Opus, mono')
    await press(root, 'Details')
    await press(root, 'Audio')
    await press(root, 'English')
    await openDetails(root)
    await expect.poll(() => facts(root)['Sound'], { timeout: 30_000 }).toBe('AAC, mono')
  }, 90_000)

  it('leave out a sound libav had to convert, rather than call it AAC', async () => {
    const { root } = await mount((await open('/eac3-tone.mkv')).file)
    await openDetails(root)
    await expect.poll(() => facts(root)['Video format']).toBe('H.264')
    // a browser that plays it as it is gets its own name and channels
    const native = MediaSource.isTypeSupported('audio/mp4; codecs="ec-3"')
    expect(facts(root)['Sound']).toBe(native ? 'Dolby Digital Plus, 5.1' : undefined)
  }, 60_000)

  it('say nothing of the decoder where the browser cannot be asked', async () => {
    const { file } = await open('/test-video.mkv')
    const { root, play } = await mount(file)
    openSettings(root)
    await expect.poll(() => row(root, 'Details'), { timeout: 30_000 }).toBeTruthy()
    const asked = vi.spyOn(MediaCapabilities.prototype, 'decodingInfo').mockRejectedValue(new TypeError('no'))
    await press(root, 'Details')
    await expect.poll(() => asked.mock.settledResults.map(({ type }) => type)).toEqual(['rejected'])
    // drawn once more, so with whatever the refusal changed
    await play({ ...file, language: 'de' })
    await expect.poll(() => Object.keys(facts(root)), { timeout: 10_000 }).toEqual(['Bild', 'Bildrate', 'Videoformat', 'Ton'])
  }, 60_000)

  it('go with it when another file comes, and are the new one\'s once that has been read', async () => {
    const { root, play } = await mount((await open('/test-video.mkv')).file)
    await openDetails(root)
    await expect.poll(() => facts(root)['Picture']).toBe('320 × 240')

    const { file } = await open('/normalizer-opus.webm')
    let answer = () => {}
    const held = new Promise<void>((resolve) => { answer = resolve })
    await play({ ...file, read: async (offset: number, length: number) => { await held; return file.read(offset, length) } })
    await expect.poll(() => root.querySelector('.popover')).toBeNull()
    openSettings(root)
    await expect.poll(() => row(root, 'Playback speed')).toBeTruthy()
    expect(row(root, 'Details')).toBeUndefined()

    answer()
    await press(root, 'Details')
    await expect.poll(() => facts(root)).toMatchObject({ 'Picture': '160 × 90', 'Video format': 'VP9', 'Sound': 'Opus, stereo' })
  }, 90_000)
})

describe('the details of a media the player does not own', () => {
  it('are not offered when nothing is known of it', async () => {
    const { root } = await mount({ media: createFakeRemoteMedia() })
    openSettings(root)
    await expect.poll(() => row(root, 'Playback speed')).toBeTruthy()
    expect(row(root, 'Details')).toBeUndefined()
  })

  it('are the size of its picture when it is a video of this page, for as long as it has one', async () => {
    const media = document.createElement('video')
    media.muted = true
    const { root } = await mount({ media })
    openSettings(root)
    await expect.poll(() => row(root, 'Playback speed')).toBeTruthy()
    expect(row(root, 'Details')).toBeUndefined()

    media.src = '/test-video.mp4'
    await press(root, 'Details')
    await expect.poll(() => facts(root)).toEqual({ 'Picture': '320 × 240' })

    media.removeAttribute('src')
    media.load()
    await expect.poll(() => facts(root)).toEqual({})
  }, 30_000)
})

describe('the names on the page', () => {
  it('are the ones people know', async () => {
    const { root } = await mount({ media: createFakeRemoteMedia() })
    const say = (details: Partial<MediaDetails>) => store.set!({ details: { width: 1920, height: 1080, ...details } })
    say({})
    await openDetails(root)
    await expect.poll(() => facts(root)).toEqual({ 'Picture': '1920 × 1080' })
    for (const [videoCodec, name] of [
      ['h264', 'H.264'], ['hevc', 'HEVC'], ['av1', 'AV1'], ['vp9', 'VP9'], ['vp8', 'VP8'], ['mpeg2video', 'MPEG-2'], ['mpeg4', 'MPEG-4'],
      ['msmpeg4v3', undefined],
    ] as const) {
      say({ videoCodec })
      await expect.poll(() => [videoCodec, facts(root)['Video format']]).toEqual([videoCodec, name])
    }
    for (const [codec, channels, name] of [
      ['aac', 1, 'AAC, mono'], ['opus', 2, 'Opus, stereo'], ['flac', 6, 'FLAC, 5.1'],
      ['ac3', 6, 'Dolby Digital, 5.1'], ['eac3', 8, 'Dolby Digital Plus, 7.1'], ['flac', 7, 'FLAC, 7 channels'],
      ['wmav2', 2, 'stereo'],
    ] as const) {
      say({ sound: { codec, channels } })
      await expect.poll(() => [codec, facts(root)['Sound']]).toEqual([codec, name])
    }
  }, 30_000)
})
