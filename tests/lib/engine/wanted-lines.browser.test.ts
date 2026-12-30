import type { SubtitleFragment } from 'libav-wasm/build/worker'
import type { PlaybackOptions, ThumbnailGeneratorOptions } from '../../../src/lib/engine'
import type { WantedLines } from '../../../src/lib/engine/playback'

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { createThumbnailGenerator, startPlayback } from '../../../src/lib/engine'
import { wantedLinesOf } from '../../../src/lib/engine/playback'
import { playerAssets } from '../../../src/asset-urls'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

const pause = () => new Promise((resolve) => setTimeout(resolve, 500))
const film = async (name: string) => new Uint8Array(await (await fetch('/' + name)).arrayBuffer())
const reader = (bytes: Uint8Array) => async (offset: number, size: number) => bytes.slice(offset, offset + size).buffer

// keyframes every ten seconds, and a line from 59 to 64 s
const FILM = 'subtitle-jump.mkv'

describe('a film', () => {
  const start = async (name: string, options: Partial<PlaybackOptions> = {}) => {
    const bytes = await film(name)
    const video = Object.assign(document.createElement('video'), { muted: true })
    const subtitles = document.createElement('div')
    document.body.append(video, subtitles)
    cleanups.push(() => { video.remove(); subtitles.remove() })
    const controller = await startPlayback({
      ...playerAssets, videoElement: video, subtitleContainer: subtitles, length: bytes.length, read: reader(bytes), ...options,
    })
    cleanups.push(() => controller.destroy())
    const goTo = async (time: number) => {
      video.currentTime = time
      await expect.poll(() => video.seeking).toBe(false)
    }
    return {
      video, controller, goTo,
      jumpTo: async (time: number) => {
        await controller.prepareSeek(time)
        await goTo(time)
      },
      wants: () => {
        const lines = wantedLinesOf(video)
        return lines && [lines.from, lines.to]
      },
      texts: () => controller.subtitleCues().map(({ text }) => text),
    }
  }
  const line = (text: string): SubtitleFragment => ({
    type: 'dialogue', streamIndex: 2, start: 59_500, end: 64_000, dialogueIndex: 0, layer: 0, content: `0,0,Default,,0,0,0,,${text}`, fields: {},
  })

  it.each(['auto', 'software'] as const)('wants the lines of the ten seconds before the keyframe of a jump, once (%s)', async (videoDecode) => {
    const { video, jumpTo, wants, texts } = await start(FILM, { videoDecode })
    expect(wants()).toBeUndefined()
    await jumpTo(62)
    expect(wants()).toEqual([50, 60])
    wantedLinesOf(video)!.give([line('Found')])
    expect(wants()).toBeUndefined()
    await expect.poll(texts).toEqual(['Found', 'During', 'After'])

    await jumpTo(15)
    expect(wants()).toEqual([0, 10])
    wantedLinesOf(video)!.give([])
    await jumpTo(62)
    // so that the next jump goes to the file again
    await expect.poll(() => video.buffered.start(0)).toBeGreaterThan(20)
    await jumpTo(15)
    expect(wants()).toBeUndefined()
  })

  it('still wants them where it went on without', async () => {
    // software decoding goes to the file again for a place that was read
    const { jumpTo, wants, texts } = await start(FILM, { videoDecode: 'software' })
    await jumpTo(62)
    await expect.poll(texts).toEqual(['During', 'After'])
    await jumpTo(15)
    await jumpTo(62)
    // Buffered audio can finish the element's seek before the software decoder returns to this keyframe.
    await expect.poll(wants).toEqual([50, 60])
  })

  it('wants them while a track of the film is shown', async () => {
    const { video, controller, jumpTo, wants, texts } = await start(FILM)
    await jumpTo(62)
    const wanted = wantedLinesOf(video)!
    controller.selectSubtitleStream(undefined)
    expect(wants()).toBeUndefined()
    // that is why it could not be read
    wanted.give()
    controller.selectSubtitleStream(3)
    expect(wants()).toEqual([50, 60])
    wanted.give([{ ...line('Found'), streamIndex: 3 }])
    expect(texts()).toContain('Found')
  })

  it('wants those before the place that it starts at, and none before its first keyframe', async () => {
    const { jumpTo, wants } = await start(FILM, { onReady: (prepareSeek) => { void prepareSeek(62) } })
    await expect.poll(wants).toEqual([50, 60])
    await jumpTo(5)
    expect(wants()).toBeUndefined()
  })

  it.each(['auto', 'software'] as const)('wants none where it came past them (%s)', async (videoDecode) => {
    const { video, jumpTo, wants } = await start(FILM, { videoDecode })
    await expect.poll(() => video.buffered.length && video.buffered.end(0), { timeout: 20_000 }).toBeGreaterThanOrEqual(30)
    await jumpTo(62)
    expect(wants()).toEqual([50, 60])
    // so that the next jump goes to the file again
    await expect.poll(() => video.buffered.start(0)).toBeGreaterThan(20)
    await jumpTo(25)
    expect(wants()).toBeUndefined()
  })

  it.each([['mp4', 'subtitle-jump.mp4'], ['a film without subtitles', 'sparse-keyframes.mkv']])('wants none in %s', async (_, name) => {
    const { jumpTo, wants } = await start(name)
    await jumpTo(62)
    expect(wants()).toBeUndefined()
  })

  it('wants none any more once they are over', async () => {
    const { video, goTo, jumpTo, wants } = await start(FILM)
    await jumpTo(62)
    // so that no jump is needed to go there
    await expect.poll(() => video.buffered.end(video.buffered.length - 1)).toBeGreaterThan(80)
    await goTo(71)
    expect(wants()).toBeUndefined()
    await goTo(69)
    expect(wants()).toEqual([50, 60])
  })

  it('takes none for a jump before the last one, nor after its end', async () => {
    const { video, controller, jumpTo, wants, texts } = await start(FILM)
    await jumpTo(62)
    const first = wantedLinesOf(video)!
    await jumpTo(35)
    const last = wantedLinesOf(video)!
    first.give([line('Late')])
    expect(texts()).not.toContain('Late')
    expect(wants()).toEqual([20, 30])
    controller.destroy()
    expect(wants()).toBeUndefined()
    last.give([line('Late')])
    expect(texts()).not.toContain('Late')
  })
})

describe('the worker of the previews', () => {
  const generate = async (bytes: Uint8Array, options: Partial<ThumbnailGeneratorOptions>) => {
    const onThumbnails = vi.fn<ThumbnailGeneratorOptions['onThumbnails']>()
    const generator = await createThumbnailGenerator({
      publicPath: playerAssets.publicPath, workerUrl: playerAssets.libavWorkerUrl, length: bytes.length, read: reader(bytes), onThumbnails, ...options,
    })
    cleanups.push(() => generator.destroy())
    return { generator, onThumbnails, made: () => onThumbnails.mock.lastCall![0].filter(({ url }) => url).map(({ startTime }) => startTime) }
  }
  /** What the film wants, which is over once it was given. */
  const wanting = () => {
    let current: WantedLines | undefined
    return {
      lines: () => current,
      want: (from: number, to: number) => {
        const give = vi.fn<WantedLines['give']>(() => { if (current === wanted) current = undefined })
        const wanted = { from, to, give }
        current = wanted
        return give
      },
    }
  }
  /** Makes the player ten times as fast, and gives the test a clock of its own. */
  const hurry = () => {
    const { setTimeout: wait } = globalThis
    vi.stubGlobal('setTimeout', (run: () => void, ms = 0) => wait(run, ms / 10))
    cleanups.push(() => vi.unstubAllGlobals())
    return (ms: number) => new Promise((resolve) => wait(resolve, ms))
  }

  it('reads the lines first, once the film has what it needs', async () => {
    let filling = true
    const { want, lines } = wanting()
    const given = want(50, 60)
    const { generator, onThumbnails, made } = await generate(await film(FILM), { lines, filling: () => filling })
    const wait = hurry()
    generator.update()
    // longer than the lines may take
    await wait(1_500)
    expect(given).not.toHaveBeenCalled()

    filling = false
    await expect.poll(made, { timeout: 20_000 }).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80])
    expect(given).toHaveBeenCalledOnce()
    // the first call says that there are no previews yet
    expect(onThumbnails.mock.invocationCallOrder[1]).toBeGreaterThan(given.mock.invocationCallOrder[0]!)
    const before = { start: 59_000, end: 64_000, content: expect.stringContaining('Before') }
    expect(given.mock.calls).toMatchObject([[[{ streamIndex: 2, ...before }, { streamIndex: 3, ...before }]]])
  })

  // ten seconds of this film are more than one read
  const LONG = 'long-gop.mkv'

  it('lets the film go before each read, and the next jump before the rest', async () => {
    const bytes = await film(LONG)
    const read = reader(bytes)
    let reads = 0
    let filling = false
    const { want, lines } = wanting()
    const { generator } = await generate(bytes, {
      lines, filling: () => filling,
      read: (offset, size) => {
        // the film goes on loading as soon as the lines have begun
        if (++reads === 1) filling = true
        return read(offset, size)
      },
    })
    reads = 0
    filling = false
    const first = want(10.01, 20.02)
    generator.update()
    await expect.poll(() => reads).toBe(1)
    await pause()
    const second = want(0, 10.01)
    await expect.poll(() => first.mock.calls, { timeout: 2_000 }).toEqual([[]])
    expect(reads).toBe(1)
    filling = false
    await expect.poll(() => second.mock.calls).toEqual([[[]]])
    expect(reads).toBeGreaterThan(2)
  })

  it.each([['all of its index', 1_500_000], ['a part of its index', 0]])('reads the lines of a film that downloads once they are there, from %s on', async (_, tail) => {
    const bytes = await film(LONG)
    const { length } = bytes
    const read = reader(bytes)
    let have: [number, number][] = [[0, 1_500_000], [length - tail, length]]
    const missed = vi.fn()
    const { want, lines } = wanting()
    const { generator } = await generate(bytes, {
      lines,
      read: async (offset, size) => {
        if (have.some(([from, to]) => from <= offset && Math.min(offset + size, length) <= to)) return read(offset, size)
        missed()
        return new ArrayBuffer(0)
      },
    })
    missed.mockClear()
    const given = want(10.01, 20.02)
    await pause()
    generator.update(have)
    await pause()
    expect(missed).not.toHaveBeenCalled()
    expect(given).not.toHaveBeenCalled()
    have = [[0, length]]
    generator.update(have)
    await expect.poll(() => given.mock.calls).toEqual([[[]]])
  })

  it('goes on with the previews when a read never ends', async () => {
    const bytes = await film(LONG)
    const read = reader(bytes)
    const { want, lines } = wanting()
    const { generator, made } = await generate(bytes, {
      lines, read: (offset, size) => lines() ? new Promise(() => {}) : read(offset, size),
    })
    hurry()
    const given = want(10.01, 20.02)
    generator.update()
    await expect.poll(() => given.mock.calls).toEqual([[]])
    await expect.poll(made, { timeout: 20_000 }).toEqual(expect.arrayContaining([0, 10.01]))
  })

  it('leaves the rest of the lines when a read took too long', async () => {
    const bytes = await film(LONG)
    const read = reader(bytes)
    const { promise: answered, resolve: answer } = Promise.withResolvers<void>()
    let reads = 0
    let filling = false
    const { want, lines } = wanting()
    const { generator } = await generate(bytes, {
      lines, filling: () => filling,
      read: async (offset, size) => {
        reads++
        if (lines()) await answered
        return read(offset, size)
      },
    })
    const wait = hurry()
    reads = 0
    const given = want(10.01, 20.02)
    generator.update()
    await expect.poll(() => reads).toBe(1)
    filling = true
    await expect.poll(() => given.mock.calls).toEqual([[]])
    answer()
    await wait(500)
    expect(reads).toBe(1)
  })

  it('reads none in a film without an index, where it would read all before them', async () => {
    const bytes = await film(FILM)
    // the id of Matroska's index, and one that means nothing
    const index = [0x1c, 0x53, 0xbb, 0x6b]
    const found = [...bytes.keys()].filter((at) => index.every((byte, offset) => bytes[at + offset] === byte))
    expect(found.length).toBeGreaterThan(0)
    for (const at of found) bytes[at + 3] = 0x6c
    const { want, lines } = wanting()
    const given = want(50, 60)
    const { generator, made } = await generate(bytes, { lines })
    generator.update()
    await expect.poll(made, { timeout: 20_000 }).toContain(0)
    await pause()
    expect(given).not.toHaveBeenCalled()
  })
})
