import type { VideoLayer } from '../../../src/lib'
import type { Corners } from './picture.fixture'

import { userEvent } from 'vite-plus/test/browser'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { snapshotOf } from '../../../src/lib/remote/protocol'
import { playerAssets } from '../../../src/asset-urls'
import { createFakeRemoteMedia } from './remote-media.fixture'
import { painted } from './subtitle-surface.fixture'
import { cornersVideo, FILE, mirrored, mistakes, paintCorners, photograph, turned } from './picture.fixture'

const WIDE = 16 / 9
const TALL = 9 / 16

const added: Element[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const element of added.splice(0)) element.remove()
})

/** What a photo leaves out: the controls, which are there and work, or the picture. */
type Without = typeof CONTROLS | '.video'
const CONTROLS = '.control-bar, .title, .tooltips'
/** A player of neither file's shape, in the middle of a black page. */
const box = ([width, height]: readonly number[] = [600, 400], without: Without = CONTROLS) => {
  const stage = document.createElement('div')
  stage.style.cssText = 'position: fixed; inset: 0; z-index: 1; display: grid; place-content: center; background: #000'
  const style = Object.assign(document.createElement('style'), { textContent: `:is(${without}) { opacity: 0 !important }` })
  const container = document.createElement('div')
  container.style.cssText = `width: ${width}px; height: ${height}px;`
  stage.append(style, container)
  document.body.append(stage)
  added.push(stage)
  return { container }
}

const source = async (file: string) => {
  const blob = await (await fetch(file)).blob()
  return { size: blob.size, read: (offset: number, length: number) => blob.slice(offset, offset + length).arrayBuffer() }
}

const rows = (root: Element) => [...root.querySelectorAll<HTMLElement>('.popover > div')]
const row = (root: Element, label: string) => rows(root).find((element) => element.textContent?.startsWith(label))

const openPicture = async (root: Element) => {
  root.querySelector<HTMLElement>('button.settings')!.click()
  await expect.poll(() => row(root, 'Picture')).toBeTruthy()
  row(root, 'Picture')!.click()
  await expect.poll(() => row(root, 'Rotate')).toBeTruthy()
}

const press = async (root: Element, label: string) => {
  await expect.poll(() => row(root, label)).toBeTruthy()
  row(root, label)!.click()
}

const local = { ...playerAssets, thumbnailsEnabled: false, preferredSubtitleLanguage: null }
const player = async (props: object, size?: number[], without?: Without) => {
  const { container: root, ...screen } = await render(<MediaPlayer {...local} {...props} />, box(size, without))
  return { root, stage: root.parentElement!, ...screen }
}

const shows = (root: Element, corners: Corners, shape: number, fill = false) =>
  expect.poll(async () => mistakes(await photograph(root), corners, shape, fill), { timeout: 10_000 }).toEqual([])

/** Which side of the screen the top of the file's picture is at, which is what the row's value says. */
const angle = (corners: Corners) =>
  [0, 90, 180, 270].find((_, side) => [corners[side], corners[(side + 1) % 4]].every((colour) => colour === FILE[0] || colour === FILE[1]))

const inside = (shape: number, turns: number) => turns % 2 ? 1 / shape : shape

describe('the picture on screen', () => {
  for (const [file, shape] of [['/picture-wide.mkv', WIDE], ['/picture-tall.mkv', TALL]] as const) {
    it(`of ${file} turns clockwise, mirrors and fills the player, in every combination`, async () => {
      const { root } = await player(await source(file))
      await shows(root, FILE, shape)
      await openPicture(root)
      const state = () => [
        row(root, 'Rotate')?.textContent,
        row(root, 'Mirror')?.getAttribute('aria-checked'),
        row(root, 'Fill the screen')?.getAttribute('aria-checked'),
        !!row(root, 'Reset'),
      ]
      let corners = FILE
      let [turns, mirror, fill] = [0, false, false]
      const check = async (what: string) => {
        await press(root, what)
        if (what === 'Rotate') [corners, turns] = [turned(corners), turns + 1]
        if (what === 'Mirror') [corners, mirror] = [mirrored(corners), !mirror]
        if (what === 'Fill the screen') fill = !fill
        await shows(root, corners, inside(shape, turns), fill)
        const straight = !fill && corners.join() === FILE.join()
        expect(state()).toEqual([`Rotate${angle(corners)}°`, String(mirror), String(fill), !straight])
      }
      const everyTurn = ['Rotate', 'Rotate', 'Rotate', 'Rotate']
      // the second Mirror of each round is pressed on a picture on its side
      const round = [...everyTurn, 'Mirror', ...everyTurn, 'Rotate', 'Mirror', 'Rotate', 'Fill the screen']
      for (const what of [...round, ...round]) await check(what)
    }, 120_000)
  }

  it('is as the file has it again after Reset or a fourth quarter, and nothing keeps a transform', async () => {
    const { root } = await player(await source('/picture-wide.mkv'))
    const marks = () => [root, ...root.querySelectorAll('.video, .video *')].filter((element) =>
      getComputedStyle(element).transform !== 'none' || element.hasAttribute('data-picture') || element.getAttribute('style')?.includes('--mp-picture')).length
    await shows(root, FILE, WIDE)
    expect(marks()).toBe(0)
    await openPicture(root)
    expect(row(root, 'Reset')).toBeUndefined()

    for (const _ of [1, 2, 3, 4]) await press(root, 'Rotate')
    await expect.poll(() => row(root, 'Reset')).toBeUndefined()
    expect(marks()).toBe(0)

    for (const what of ['Rotate', 'Mirror', 'Fill the screen']) await press(root, what)
    await shows(root, mirrored(turned(FILE)), TALL, true)
    expect(marks()).toBeGreaterThan(0)
    await press(root, 'Reset')
    await shows(root, FILE, WIDE)
    expect(marks()).toBe(0)
    expect(rows(root).map((element) => element.textContent)).toEqual(['Picture', 'Rotate0°', 'Mirror', 'Fill the screen', 'Save screenshot', 'Minimal UI'])
  }, 30_000)

  /** Through Media Source Extensions Safari shows a picture as it lies in the file (iOS and iPadOS 26.5, 2026-12-23). */
  const likeSafari = () => {
    vi.spyOn(Navigator.prototype, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.')
    const { appendBuffer } = SourceBuffer.prototype
    vi.spyOn(SourceBuffer.prototype, 'appendBuffer').mockImplementation(function (this: SourceBuffer, data) {
      const bytes = new Uint8Array(data as ArrayBuffer)
      const matrix = new TextDecoder('latin1').decode(bytes).indexOf('tkhd') + 44
      if (matrix > 44) [0x10000, 0, 0, 0, 0x10000].forEach((value, index) => new DataView(bytes.buffer).setUint32(matrix + index * 4, value))
      appendBuffer.call(this, bytes)
    })
  }

  for (const [file, engine] of [
    ['/picture-turned.mp4', 'Chromium'], ['/picture-turned.mp4', 'Safari'], ['/picture-turned-hi10.mp4', 'Safari'], ['/picture-turned.mkv', 'Safari'],
  ] as const) {
    it(`of ${file} stands upright in ${engine}, as a phone filmed it, and the viewer's own turns come on top`, async () => {
      if (engine === 'Safari') likeSafari()
      const { root, rerender } = await player(await source(file))
      await shows(root, FILE, TALL)
      expect(snapshotOf(root.querySelector('video')!)).toMatchObject({ videoWidth: 90, videoHeight: 160 })
      const settings = root.querySelector<HTMLElement>('button.settings')!
      settings.click()
      await press(root, 'Details')
      await expect.poll(() => row(root, 'Picture')?.textContent).toBe('Picture90 × 160')
      settings.click()
      await openPicture(root)
      const state = () => [row(root, 'Rotate')?.textContent, !!row(root, 'Reset')]
      expect(state()).toEqual(['Rotate0°', false])
      await press(root, 'Rotate')
      await shows(root, turned(FILE), WIDE)
      expect(state()).toEqual(['Rotate90°', true])
      await press(root, 'Mirror')
      await shows(root, mirrored(turned(FILE)), WIDE)
      await press(root, 'Fill the screen')
      await shows(root, mirrored(turned(FILE)), WIDE, true)
      await press(root, 'Reset')
      await shows(root, FILE, TALL)
      expect(state()).toEqual(['Rotate0°', false])

      await rerender(<MediaPlayer {...local} {...await source('/picture-wide.mkv')} />)
      await shows(root, FILE, WIDE)

      await rerender(<MediaPlayer {...local} {...await source(file)} />)
      await shows(root, FILE, TALL)
      const { video, stop } = await cornersVideo(160, 90)
      const onPage = <div style={{ height: '100%' }} ref={(slot) => { slot?.replaceChildren(video) }} />
      await rerender(<MediaPlayer media={video}>{onPage}</MediaPlayer>)
      await shows(root, FILE, WIDE)
      stop()
    }, 60_000)
  }

  it('belongs to one file: the next one in the same player starts straight, and the app is told of nothing to keep', async () => {
    const [wide, tall] = await Promise.all([source('/picture-wide.mkv'), source('/picture-tall.mkv')])
    const changes: object[] = []
    const onSettingsChange = (change: object) => { changes.push(change) }
    const { root, rerender } = await player({ ...wide, onSettingsChange })
    const video = root.querySelector('video')
    await openPicture(root)
    await press(root, 'Rotate')
    await press(root, 'Fill the screen')
    await shows(root, turned(FILE), TALL, true)

    await rerender(<MediaPlayer {...local} {...tall} onSettingsChange={onSettingsChange} />)
    await shows(root, FILE, TALL)
    expect(root.querySelector('video')).toBe(video)
    expect(row(root, 'Rotate')!.textContent).toBe('Rotate0°')
    // and can be turned as well as the first
    await press(root, 'Rotate')
    await shows(root, turned(FILE), WIDE)
    expect(changes).toEqual([])
  }, 30_000)

  it('follows the player into full screen, where it has another shape', async () => {
    const { root } = await player(await source('/picture-wide.mkv'), [400, 400])
    await openPicture(root)
    await press(root, 'Rotate')
    await shows(root, turned(FILE), TALL)
    await userEvent.click(root.querySelector('button.full-screen')!)
    try {
      await expect.poll(() => !!document.fullscreenElement, { timeout: 5_000 }).toBe(true)
      const screen = document.fullscreenElement!
      await expect.poll(() => screen.clientWidth / screen.clientHeight).toBeGreaterThan(1.5)
      await shows(screen, turned(FILE), TALL)
    } finally {
      await document.exitFullscreen()
    }
    await shows(root, turned(FILE), TALL)
  }, 30_000)

  it('is the software decoder\'s', async () => {
    const { root } = await player({ ...await source('/picture-wide.mkv'), videoDecode: 'software' })
    await shows(root, FILE, WIDE)
    expect(root.querySelector('video')!.videoWidth).toBe(0)
    await openPicture(root)
    await press(root, 'Rotate')
    await shows(root, turned(FILE), TALL)
    await press(root, 'Mirror')
    await shows(root, mirrored(turned(FILE)), TALL)
    await press(root, 'Fill the screen')
    await shows(root, mirrored(turned(FILE)), TALL, true)
  }, 30_000)

  it('is a video layer\'s, also of one that starts later', async () => {
    // the file's picture upside down, so the one below cannot pass for it
    const colours = turned(turned(FILE))
    const layer: VideoLayer = ({ canvas }) => {
      paintCorners(Object.assign(canvas, { width: 160, height: 90, hidden: false }), colours)
      return { onOutput: () => {}, destroy: () => {} }
    }
    const wide = await source('/picture-wide.mkv')
    const { root, rerender } = await player({ ...wide, videoLayer: layer })
    await shows(root, colours, WIDE)
    const video = root.querySelector('video')!
    await expect.poll(() => video.readyState, { timeout: 10_000 }).toBeGreaterThanOrEqual(2)
    // which would make an interpolating layer start over
    let resizes = 0
    video.addEventListener('resize', () => { resizes++ })
    await openPicture(root)
    await press(root, 'Rotate')
    await shows(root, turned(colours), TALL)
    expect(resizes).toBe(0)
    await rerender(<MediaPlayer {...local} {...wide} />)
    await shows(root, turned(FILE), TALL)
    await rerender(<MediaPlayer {...local} {...wide} videoLayer={layer} />)
    await shows(root, turned(colours), TALL)
  }, 30_000)
})

describe('the picture of a media the page owns', () => {
  it('turns when it is a video of this page, wherever the page moves it, with nothing else the page put beside it', async () => {
    const [first, second, other] = await Promise.all([cornersVideo(160, 90), cornersVideo(90, 160), cornersVideo(90, 160)])
    other.video.style.cssText = 'position: absolute; inset: 0; visibility: hidden'
    const Host = ({ video, place = 'here' }: { video: HTMLVideoElement, place?: string }) => (
      <MediaPlayer media={video}>
        <div key={place} style={{ height: '100%' }} ref={(slot) => { slot?.replaceChildren(video, other.video) }} />
      </MediaPlayer>
    )
    try {
      const { container: root, rerender } = await render(<Host video={first.video} />, box())
      await shows(root, FILE, WIDE)
      await openPicture(root)
      await press(root, 'Rotate')
      await shows(root, turned(FILE), TALL)
      expect(getComputedStyle(other.video).transform).toBe('none')

      await rerender(<Host video={first.video} place='there' />)
      await shows(root, turned(FILE), TALL)
      expect(row(root, 'Rotate')!.textContent).toBe('Rotate90°')

      await rerender(<Host video={second.video} />)
      await shows(root, FILE, TALL)
      expect(row(root, 'Rotate')!.textContent).toBe('Rotate0°')
    } finally {
      for (const { stop } of [first, second, other]) stop()
    }
  }, 30_000)

  it('is not offered where the player has no picture to turn: another document\'s media, a frame\'s video, and sound', async () => {
    const frame = document.body.appendChild(document.createElement('iframe'))
    added.push(frame)
    const framed = frame.contentDocument!.body.appendChild(frame.contentDocument!.createElement('video'))
    for (const media of [createFakeRemoteMedia(), framed, document.createElement('audio')]) {
      const { container: root, unmount } = await render(<MediaPlayer media={media} />, box())
      root.querySelector<HTMLElement>('button.settings')!.click()
      await expect.poll(() => row(root, 'Playback speed')).toBeTruthy()
      expect(row(root, 'Picture')).toBeUndefined()
      await unmount()
    }
  })
})

describe('the Picture page', () => {
  it('goes for good with a media that goes away, and its menu with it', async () => {
    const { video, stop } = await cornersVideo(160, 90)
    const Host = ({ media }: { media: HTMLVideoElement | null }) => (
      <MediaPlayer media={media}><div ref={(slot) => { slot?.replaceChildren(video) }} /></MediaPlayer>
    )
    const { container: root, rerender } = await render(<Host media={video} />, box())
    await openPicture(root)
    await rerender(<Host media={null} />)
    // so the next press on the button opens it, and is not spent on a menu nobody sees
    await expect.poll(() => root.querySelector('button.settings')!.getAttribute('aria-expanded')).toBe('false')
    await rerender(<Host media={video} />)
    expect(rows(root)).toEqual([])
    stop()
  })

  it('is worked from the keyboard, stays open and leaves playback alone', async () => {
    const { root } = await player(await source('/picture-wide.mkv'))
    const video = root.querySelector('video')!
    await shows(root, FILE, WIDE)
    const tabTo = async (find: () => Element | null | undefined) => {
      for (let step = 0; step < 40 && (!find() || document.activeElement !== find()); step++) await userEvent.tab()
      expect(document.activeElement).toBe(find())
    }
    await tabTo(() => root.querySelector('button.settings'))
    await userEvent.keyboard('{Enter}')
    await tabTo(() => row(root, 'Picture'))
    await userEvent.keyboard('{Enter}')
    // opened with a key, so the focus is on its title
    await expect.poll(() => row(root, 'Rotate')).toBeTruthy()
    await expect.poll(() => document.activeElement?.textContent).toBe('Picture')

    await userEvent.tab()
    await userEvent.keyboard('{Enter} ')
    await expect.poll(() => document.activeElement?.textContent).toBe('Rotate180°')
    await userEvent.tab()
    await userEvent.keyboard(' ')
    await expect.poll(() => row(root, 'Mirror')!.getAttribute('aria-checked')).toBe('true')
    await userEvent.tab()
    await userEvent.keyboard('{Enter}')
    await expect.poll(() => row(root, 'Fill the screen')!.getAttribute('aria-checked')).toBe('true')
    await shows(root, mirrored(turned(turned(FILE))), WIDE, true)
    await userEvent.tab()
    expect(document.activeElement?.textContent).toBe('Reset')
    await userEvent.keyboard('{Enter}')
    await shows(root, FILE, WIDE)
    // Reset has gone, and the focus is still in the menu
    expect(document.activeElement?.textContent).toBe('Picture')
    await userEvent.tab()
    await userEvent.keyboard(' ')
    await expect.poll(() => document.activeElement?.textContent).toBe('Rotate90°')
    expect(video.paused).toBe(true)

    await userEvent.keyboard('{Escape}')
    await expect.poll(() => row(root, 'Playback speed')).toBeTruthy()
  }, 30_000)
})

describe('the ambient light', () => {
  /** The colours beside the picture, clockwise from the top left, `out` pixels from the player's own edge. */
  const beside = async (stage: Element, root: Element, out: number): Promise<Corners> => {
    const { at } = await photograph(stage)
    const [outer, inner] = [stage, root].map((element) => element.getBoundingClientRect()) as [DOMRect, DOMRect]
    const [left, right] = [inner.left - outer.left - out, inner.right - outer.left + out].map(Math.round) as [number, number]
    const [top, bottom] = [0.25, 0.75].map((part) => Math.round(inner.top - outer.top + inner.height * part)) as [number, number]
    return [at(left, top), at(right, top), at(right, bottom), at(left, bottom)]
  }

  it('around the player and in its bars has the colours of the side they are on', async () => {
    const { root, stage } = await player({ ...await source('/picture-wide.mkv'), ambientMode: true })
    await openPicture(root)
    let corners = FILE
    for (const [what, change] of [['Rotate', turned], ['Mirror', mirrored], ['Rotate', turned], ['Rotate', turned], ['Reset', () => FILE]] as const) {
      await press(root, what)
      corners = change(corners)
      await expect.poll(() => beside(stage, root, 25), { timeout: 5_000 }).toEqual(corners)
      // the bars are beside the picture only while it is on its side
      if (row(root, 'Rotate')!.textContent!.match(/90|270/)) await expect.poll(() => beside(stage, root, -40), { timeout: 5_000 }).toEqual(corners)
    }
  }, 30_000)

  it('comes to the bars that only a turn uncovers, while the video plays', async () => {
    const { root, stage } = await player({ ...await source('/picture-wide.mkv'), ambientMode: { glow: false } }, [640, 360])
    await shows(root, FILE, WIDE)
    await openPicture(root)
    const video = root.querySelector('video')!
    video.muted = true
    await video.play()
    await press(root, 'Rotate')
    await expect.poll(() => beside(stage, root, -40), { timeout: 5_000 }).toEqual(turned(FILE))
  }, 30_000)
})

describe('the seek preview', () => {
  const image = (width: number, height: number) => {
    const canvas = Object.assign(document.createElement('canvas'), { width, height })
    paintCorners(canvas, FILE)
    return canvas
  }
  const blobOf = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve) => { canvas.toBlob((blob) => resolve(blob!)) })

  it('is turned and mirrored too, whole, whichever way the file lies', async () => {
    for (const [file, shape, preview] of [
      ['/picture-wide.mkv', WIDE, { url: image(320, 180).toDataURL() }],
      ['/picture-tall.mkv', TALL, { blob: await blobOf(image(180, 320)) }],
    ] as const) {
      const { root, unmount } = await player({ ...await source(file), thumbnails: { at: () => ({ ...preview, startTime: 0, endTime: 4 }) } }, undefined, '.video')
      const bar = root.querySelector('.progress-bar')!
      const { left, width, top } = bar.getBoundingClientRect()
      const previewShows = (corners: Corners) => expect.poll(async () => {
        bar.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: left + width / 2, clientY: top }))
        const preview = root.querySelector('.thumbnail')!
        return preview.firstElementChild ? mistakes(await photograph(preview), corners, 1 / shape) : 'nothing'
      }, { timeout: 10_000 }).toEqual([])
      const pressAndClose = async (what: string) => {
        await openPicture(root)
        await press(root, what)
        root.querySelector<HTMLElement>('button.settings')!.click()
      }
      await pressAndClose('Rotate')
      await previewShows(turned(FILE))
      await pressAndClose('Mirror')
      await previewShows(mirrored(turned(FILE)))
      await unmount()
    }
  }, 60_000)
})

describe('what is over the picture', () => {
  it('stays where and as it is: subtitles, title and controls', async () => {
    const { root } = await player({ ...await source('/picture-wide.mkv'), preferredSubtitleLanguage: undefined, title: 'A film' })
    const surface = () => root.querySelector<HTMLCanvasElement>('.subtitles canvas')
    const before = await painted(surface, 15_000)
    expect(before).not.toBeNull()
    const boxes = () => ['.subtitles', '.subtitles canvas', '.title', '.control-bar', 'button.play'].map((selector) => {
      const { x, y, width, height } = root.querySelector(selector)!.getBoundingClientRect()
      return [x, y, width, height].map(Math.round)
    })
    /** Where the screen is quite white, which is inside the letters and nowhere in the file. */
    const letters = async () => {
      const { data } = await photograph(root)
      const white: number[] = []
      for (let i = 0; i < data.length; i += 4) if (Math.min(data[i]!, data[i + 1]!, data[i + 2]!) > 240) white.push(i)
      return white
    }
    await openPicture(root)
    const [where, white] = [boxes(), await letters()]
    expect(white.length).toBeGreaterThan(200)
    for (const what of ['Rotate', 'Mirror', 'Fill the screen', 'Rotate']) {
      await press(root, what)
      await expect.poll(letters, { timeout: 5_000 }).toEqual(white)
      expect(boxes()).toEqual(where)
    }
    expect((await painted(surface, 5_000))!.box).toEqual(before!.box)
  }, 60_000)
})
