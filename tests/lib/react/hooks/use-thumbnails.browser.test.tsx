import type { UseSeekThumbnailsOptions } from '../../../../src/lib/react/hooks/use-thumbnails'
import type { DownloadedRange } from '../../../../src/lib/react/source-feature'

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { renderHook } from 'vitest-browser-react'

import { useSeekThumbnails } from '../../../../src/lib/react/hooks/use-thumbnails'
import { playerAssets } from '../../../../src/asset-urls'

// over 1 MB, so the head the thumbnailer reads first is only a part of the file
const FIXTURE = '/step-tone.mkv'

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** A reopened torrent, whose reads are refused until the engine has said which pieces it has. */
const reopened = async ({ refuseForever = false } = {}) => {
  const size = Number((await fetch(FIXTURE, { method: 'HEAD' })).headers.get('content-length'))
  if (!size) throw new Error('run `node scripts/fixture.mjs` to generate the test media')
  const state = { landed: false, refusals: 0 }
  const read = async (offset: number, length: number) => {
    if (!state.landed || refuseForever) {
      state.refusals++
      throw new Error('not downloaded yet')
    }
    const end = Math.min(offset + length, size) - 1
    if (end < offset) return new ArrayBuffer(0)
    return (await fetch(FIXTURE, { headers: { range: `bytes=${offset}-${end}` } })).arrayBuffer()
  }
  return { size, state, read }
}

/** When each thumbnailer was born, and which are not yet destroyed: every boot makes a libav worker. */
const watchBoots = () => {
  const boots: number[] = []
  const live = new Set<Worker>()
  // A fresh subclass breaks instanceof Worker for the previous boot while libav is still closing its ports.
  vi.stubGlobal('Worker', new Proxy(Worker, {
    construct(Target, [url, options]: ConstructorParameters<typeof Worker>) {
      const worker = new Target(url, options)
      if (!String(url).includes('libav-worker')) return worker
      boots.push(performance.now())
      live.add(worker)
      const terminate = worker.terminate.bind(worker)
      worker.terminate = () => { live.delete(worker); terminate() }
      return worker
    },
  }))
  return { boots, live }
}

const mount = (source: Pick<UseSeekThumbnailsOptions, 'read'> & { size: number }, downloaded: DownloadedRange[] = []) =>
  renderHook((ranges?: DownloadedRange[]) => useSeekThumbnails({
    publicPath: playerAssets.publicPath,
    workerUrl: playerAssets.libavWorkerUrl,
    length: source.size,
    read: source.read,
    downloadedRanges: ranges,
  }), { initialProps: downloaded })

describe('seekbar previews on a reopened torrent', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('still recognizes a worker finishing a previous boot when tracking restarts', () => {
    const previous = watchBoots()
    const worker = new Worker(playerAssets.libavWorkerUrl, { type: 'module' })
    try {
      expect(previous.live.has(worker)).toBe(true)
      vi.unstubAllGlobals()
      const current = watchBoots()
      expect(worker).toBeInstanceOf(Worker)
      expect(current.live.has(worker)).toBe(false)
    } finally {
      worker.terminate()
    }
    expect(previous.live.size).toBe(0)
  })

  it('boots again as soon as the head shows as downloaded, not on the backoff timer', async () => {
    const { boots } = watchBoots()
    const source = await reopened()
    const { result, rerender } = await mount(source)
    // the control: the first boot asked for the head and was refused
    await expect.poll(() => source.state.refusals, { timeout: 10_000 }).toBeGreaterThan(0)
    await sleep(300)
    expect(boots.length).toBe(1)

    source.state.landed = true
    const landedAt = performance.now()
    await rerender([{ startByteOffset: 0, endByteOffset: source.size }])
    await expect.poll(() => boots.length, { timeout: 10_000 }).toBe(2)
    expect(boots[1]! - landedAt).toBeLessThan(1000)
    await expect.poll(() => result.current.thumbnails.filter(({ url }) => url).length, { timeout: 20_000 }).toBeGreaterThan(0)
    // and the backoff timer the refusal set does not boot a third
    await sleep(boots[0]! + 6000 - performance.now())
    expect(boots.length).toBe(2)
  }, 40_000)

  it('boots again at once when the head showed while the refused boot was still failing', async () => {
    const { boots } = watchBoots()
    const source = await reopened()
    let release!: () => void
    const held = new Promise<void>((done) => { release = done })
    let asked = 0
    const { result, rerender } = await mount({
      ...source,
      read: async (offset, length) => {
        if (source.state.landed) return source.read(offset, length)
        asked++
        await held
        throw new Error('not downloaded yet')
      },
    })
    await expect.poll(() => asked, { timeout: 10_000 }).toBeGreaterThan(0)
    source.state.landed = true
    await rerender([{ startByteOffset: 0, endByteOffset: source.size }])
    await sleep(300)
    // the control: nothing booted while the first one waited on its read
    expect(boots.length).toBe(1)

    const releasedAt = performance.now()
    release()
    await expect.poll(() => boots.length, { timeout: 10_000 }).toBe(2)
    expect(boots[1]! - releasedAt).toBeLessThan(1000)
    await expect.poll(() => result.current.thumbnails.filter(({ url }) => url).length, { timeout: 20_000 }).toBeGreaterThan(0)
  }, 40_000)

  it('goes again at once only for the boot that began without the head, and keeps the backoff after', async () => {
    const { boots } = watchBoots()
    const source = await reopened({ refuseForever: true })
    const { rerender } = await mount(source)
    await expect.poll(() => source.state.refusals, { timeout: 10_000 }).toBeGreaterThan(0)
    await sleep(300)
    expect(boots.length).toBe(1)

    await rerender([{ startByteOffset: 0, endByteOffset: 1_000_000 }])
    // the control: the head arriving did start a boot
    await expect.poll(() => boots.length, { timeout: 3000 }).toBe(2)
    // the download goes on, every update holding the head, and each would start a boot if any failure could
    for (let have = 1_050_000; have <= source.size; have += 50_000) {
      await rerender([{ startByteOffset: 0, endByteOffset: have }])
      await sleep(250)
    }
    expect(boots.length).toBe(2)
  }, 40_000)

  it('starts no second boot when the head lands while the backoff timer\'s boot is in flight', async () => {
    const { boots, live } = watchBoots()
    const source = await reopened()
    let release!: () => void
    const held = new Promise<void>((done) => { release = done })
    let hold = false
    let waiting = 0
    const { result, rerender, unmount } = await mount({
      ...source,
      read: async (offset, length) => {
        if (hold) {
          waiting++
          await held
        }
        return source.read(offset, length)
      },
    })
    await expect.poll(() => source.state.refusals, { timeout: 10_000 }).toBeGreaterThan(0)
    hold = true
    // the control: the timer started the next boot, whose read now waits
    await expect.poll(() => waiting, { timeout: 10_000 }).toBeGreaterThan(0)
    expect(boots.length).toBe(2)

    source.state.landed = true
    await rerender([{ startByteOffset: 0, endByteOffset: source.size }])
    await sleep(500)
    expect(boots.length).toBe(2)
    release()
    await expect.poll(() => result.current.thumbnails.filter(({ url }) => url).length, { timeout: 20_000 }).toBeGreaterThan(0)
    await unmount()
    await expect.poll(() => live.size, { timeout: 3000 }).toBe(0)
  }, 40_000)
})

describe('seekbar previews of a film that is still downloading', () => {
  const HEAD: [number, number] = [0, 1_100_000]
  const spans = (have: [number, number][]) => have.map(([startByteOffset, endByteOffset]) => ({ startByteOffset, endByteOffset }))

  /** Refuses to read what is not there, as a torrent's reader for the previews does. */
  const download = async (first: (size: number) => [number, number][], refusal = Promise.resolve()) => {
    const film = await (await fetch(FIXTURE)).arrayBuffer()
    const size = film.byteLength
    let have = first(size)
    const state = { refusals: 0 }
    const { result, rerender } = await mount({
      size,
      read: async (offset, length) => {
        const end = Math.min(offset + length, size)
        if (have.some(([from, to]) => from <= offset && end <= to)) return film.slice(offset, end)
        state.refusals++
        await refusal
        throw new Error('not downloaded yet')
      },
    }, spans(have))
    return {
      state, result,
      finish: async () => {
        have = [[0, size]]
        await rerender(spans(have))
      },
    }
  }

  const expectOneForEachPlace = async (result: Awaited<ReturnType<typeof download>>['result']) => {
    const drawn = () => result.current.thumbnails.filter(({ url }) => url)
    await expect.poll(() => drawn().length, { timeout: 20_000 }).toBeGreaterThan(5)
    expect(Math.max(...drawn().map(({ startTime, endTime }) => endTime - startTime))).toBeLessThan(15)
  }

  it('has one for each place though the end of the film came before the piece in front of it', async () => {
    // the list of its keyframes, 1,207 bytes at the very end, begins in the missing piece
    const { result, state, finish } = await download((size) => [HEAD, [size - 600, size]])
    await expect.poll(() => result.current.thumbnails.length, { timeout: 10_000 }).toBeGreaterThan(0)
    // the control: the list was asked for and is not known
    expect(state.refusals).toBeGreaterThan(0)
    await finish()
    await expectOneForEachPlace(result)
  }, 40_000)

  it('has one for each place though the rest of the film came during the first look at it', async () => {
    let release!: () => void
    const { result, state, finish } = await download(() => [HEAD], new Promise((done) => { release = done }))
    await expect.poll(() => state.refusals, { timeout: 10_000 }).toBeGreaterThan(0)
    await finish()
    release()
    await expectOneForEachPlace(result)
  }, 40_000)
})
