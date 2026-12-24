import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import { makeRemuxer } from 'libav-wasm'

import MediaPlayer from '../../../src/lib/react/video-player'
import { attachVolumeNormalizer } from '../../../src/lib/audio/volume-normalizer'
import { startLoudnessAnalysis } from '../../../src/lib/audio/loudness-analysis'
import { isFilling } from '../../../src/lib/engine/playback'
import { audioSamplesOf, audioTrackOf } from '../../../src/lib/audio/volume-normalizer-worklet.js'
import { inputToRemuxerInput } from '../../../src/lib/utils/source'
import { playerAssets } from '../../../src/asset-urls'
import { openFilm } from '../engine/matroska.fixture'

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

const bytesOf = async (url: string) => {
  const response = await fetch(url)
  if (!response.ok) throw new Error('run `node scripts/fixture.mjs` to generate the test media')
  return response.arrayBuffer()
}

/** Every worker the page starts, what each posts back, and which were terminated. */
const watchWorkers = (redirect?: (url: string) => string | undefined) => {
  const workers: { url: string, messages: any[], terminated: boolean }[] = []
  const Native = Worker
  vi.stubGlobal('Worker', class extends Native {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(redirect?.(String(url)) ?? url, options)
      const entry = { url: String(url), messages: [] as any[], terminated: false }
      workers.push(entry)
      this.addEventListener('message', ({ data }) => entry.messages.push(data))
      const terminate = this.terminate.bind(this)
      this.terminate = () => { entry.terminated = true; terminate() }
    }
  })
  const analysis = () => workers.find(({ url }) => url.includes('volume-normalizer-worklet'))
  // the analysed seconds, as the worker last reported them
  const covered = () => {
    const reports = analysis()?.messages.filter(({ spans }) => spans) ?? []
    const spans: [number, number][] = reports.at(-1)?.spans ?? []
    return spans.reduce((total, [from, to]) => total + to - from, 0)
  }
  const last = () => analysis()?.messages.findLast(({ spans }) => spans)
  return { workers, analysis, covered, last }
}

const mountIn = () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 640px; height: 360px;'
  document.body.append(container)
  return container
}

describe('the analysis ahead, in the player', () => {
  beforeEach(async () => { await userEvent.click(document.body) })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('reads only the downloaded bytes, through the background reader, and analyses more as more arrives', async () => {
    const url = '/normalizer-flac.mkv'
    const file = await bytesOf(url)
    const size = file.byteLength
    const read = async (offset: number, length: number) => file.slice(offset, Math.min(offset + length, size))
    const background: [number, number][] = []
    const thumbnailRead = async (offset: number, length: number) => {
      background.push([offset, Math.min(offset + length, size)])
      return read(offset, length)
    }
    const { analysis, covered } = watchWorkers()
    const container = document.createElement('div')
    container.style.cssText = 'width: 640px; height: 360px;'
    document.body.append(container)
    const props = { read, size, thumbnailRead, thumbnailsEnabled: false, ...playerAssets, autoplay: true }
    // the start of the file, and its last pieces, which a torrent fetches early since Matroska keeps its index there
    const tail = Math.round(0.99 * size)
    const downloaded = (fraction: number) => [
      { startByteOffset: 0, endByteOffset: Math.round(fraction * size) },
      { startByteOffset: tail, endByteOffset: size },
    ]
    const outside = (fraction: number) => background.filter(([start, end]) => end > fraction * size && start < tail)
    const screen = await render(<MediaPlayer {...props} downloadedRanges={downloaded(0.3)} />, { container })

    await expect.poll(covered, { timeout: 30_000 }).toBeGreaterThan(5)
    await sleep(2000)
    const first = covered()
    // a third of the bytes is under a third of the minute, and nothing was asked of the rest
    expect(first).toBeLessThan(20)
    expect(background.length).toBeGreaterThan(0)
    expect(outside(0.3)).toEqual([])

    await screen.rerender(<MediaPlayer {...props} downloadedRanges={downloaded(0.6)} />)
    await expect.poll(covered, { timeout: 30_000 }).toBeGreaterThan(first + 5)
    await sleep(2000)
    expect(covered()).toBeLessThan(40)
    expect(outside(0.6)).toEqual([])

    await screen.rerender(<MediaPlayer {...props} downloadedRanges={downloaded(1)} />)
    await expect.poll(() => analysis()!.messages.findLast(({ spans }) => spans)?.end ?? null, { timeout: 30_000 }).not.toBeNull()
    await expect.poll(covered, { timeout: 30_000 }).toBeGreaterThan(59.9)
    await screen.unmount()
  }, 120_000)

  it('leaves a slow source to the film whenever that has to load, and analyses what it loads then', async () => {
    const file = await bytesOf('/normalizer-flac.mkv')
    const size = file.byteLength
    const { analysis, covered, last } = watchWorkers()
    const container = mountIn()
    const video = () => container.querySelector('video')!
    // how much of the file the film gets for now, beside the index at its end
    let until = size / 4
    const read = async (offset: number, length: number) => {
      do await sleep(150)
      while (offset > until && offset < 0.99 * size)
      return file.slice(offset, offset + length)
    }
    const filling: boolean[] = []
    const background = async (offset: number, length: number) => {
      filling.push(isFilling(video()))
      // at its first read behind what the film loaded, the viewer moves a little further on than that
      if (offset > size / 3 && offset < 0.99 * size && !video().currentTime) {
        until = 0
        video().currentTime = 34
      }
      return file.slice(offset, offset + length)
    }
    const props = { read, size, bufferSize: 500_000, thumbnailRead: background, thumbnailsEnabled: false, ...playerAssets }
    const screen = await render(<MediaPlayer {...props} />, { container })
    await expect.poll(covered, { timeout: 30_000 }).toBeGreaterThan(10)
    expect(filling).toEqual([])

    // the film has enough for now, and the analysis reads on from there, until the film needs more
    until = size
    await expect.poll(covered, { timeout: 30_000 }).toBeGreaterThan(38)
    video().currentTime = 50
    const ended = () => analysis()!.messages.filter(({ type }) => type === 'ended').length
    await expect.poll(ended, { timeout: 30_000 }).toBe(2)
    until = 0.9 * size
    const analysed = () => (last()!.spans as [number, number][]).some(([from, to]) => from <= 51 && to >= 52)
    await expect.poll(analysed, { timeout: 30_000 }).toBe(true)

    until = size
    await expect.poll(covered, { timeout: 30_000 }).toBeGreaterThan(59.9)
    expect(filling).not.toContain(true)
    await screen.unmount()
  }, 120_000)

  it('reads nothing itself from a source only twice as fast as the film plays, also once that has enough', async () => {
    const file = await bytesOf('/normalizer-flac.mkv')
    const size = file.byteLength
    const { covered } = watchWorkers()
    const container = mountIn()
    const video = () => container.querySelector('video')!
    // four times as fast as the film, for a viewer who plays it at double speed
    const read = async (offset: number, length: number) => {
      const piece = file.slice(offset, offset + length)
      await sleep(piece.byteLength / size * 60_000 / 4)
      return piece
    }
    const background = vi.fn(read)
    const props = { read, size, bufferSize: 500_000, thumbnailRead: background, thumbnailsEnabled: false, ...playerAssets }
    const screen = await render(<MediaPlayer {...props} />, { container })
    await expect.poll(covered, { timeout: 30_000 }).toBeGreaterThan(0)
    video().playbackRate = 2
    await expect.poll(() => covered() > 25 && !isFilling(video()), { timeout: 30_000 }).toBe(true)
    await sleep(1000)
    video().currentTime = 5
    await expect.poll(covered, { timeout: 30_000 }).toBeGreaterThan(33)
    expect(background).not.toHaveBeenCalled()
    // the control: bytes that a download has brought it does read
    await screen.rerender(<MediaPlayer {...props} downloadedRanges={[{ startByteOffset: 0, endByteOffset: size }]} />)
    await expect.poll(() => background.mock.calls.length, { timeout: 30_000 }).toBeGreaterThan(0)
    await screen.unmount()
  }, 60_000)

  it('analyses what the film loads after a move that comes while the analysis opens the file', async () => {
    const file = await bytesOf('/normalizer-flac.mkv')
    const size = file.byteLength
    const { last } = watchWorkers()
    const container = mountIn()
    let until = size
    const read = async (offset: number, length: number) => {
      do await sleep(150)
      while (offset > until && offset < 0.99 * size)
      return file.slice(offset, offset + length)
    }
    // the viewer moves at its first read, to where the film does not get all that it wants
    const background = vi.fn(async (offset: number, length: number) => {
      until = 0.9 * size
      container.querySelector('video')!.currentTime = 50
      return file.slice(offset, offset + length)
    })
    const props = { read, size, bufferSize: 500_000, thumbnailRead: background, thumbnailsEnabled: false, ...playerAssets }
    const screen = await render(<MediaPlayer {...props} />, { container })
    const analysed = () => (last()?.spans as [number, number][] | undefined)?.some(([from, to]) => from <= 51 && to >= 52)
    await expect.poll(analysed, { timeout: 30_000 }).toBe(true)
    // the control: the analysis still waits to read on
    expect(background).toHaveBeenCalledOnce()
    until = size
    await screen.unmount()
  }, 60_000)

  it('leaves the source of the next film in the same player to that film until it is open', async () => {
    const file = await bytesOf('/step-tone.mkv')
    const { covered } = watchWorkers()
    const props = { thumbnailsEnabled: false, ...playerAssets }
    const read = async (offset: number, length: number) => file.slice(offset, offset + length)
    const screen = await render(<MediaPlayer {...props} read={read} size={file.byteLength} />, { container: mountIn() })
    await expect.poll(covered, { timeout: 30_000 }).toBeGreaterThan(5)
    const unanswered = vi.fn(() => new Promise<ArrayBuffer>(() => {}))
    const background = vi.fn(read)
    await screen.rerender(<MediaPlayer {...props} read={unanswered} size={file.byteLength - 1} thumbnailRead={background} />)
    await expect.poll(() => unanswered.mock.calls.length, { timeout: 30_000 }).toBeGreaterThan(0)
    await sleep(1000)
    expect(background).not.toHaveBeenCalled()
    await screen.unmount()
  }, 60_000)

  // a torrent fetches from the new playhead after a seek, so the bytes the analysis waited on may never come
  it('leaves a read that waits on a download for a seek past it, and analyses where the playhead went', async () => {
    const file = await bytesOf('/normalizer-flac.mkv')
    const size = file.byteLength
    const read = async (offset: number, length: number) => file.slice(offset, Math.min(offset + length, size))
    const { covered, last } = watchWorkers()
    const props = { read, size, thumbnailRead: read, thumbnailsEnabled: false, ...playerAssets, autoplay: true }
    const tail = Math.round(0.99 * size)
    const screen = await render(<MediaPlayer {...props} downloadedRanges={[
      { startByteOffset: 0, endByteOffset: Math.round(0.3 * size) },
      { startByteOffset: tail, endByteOffset: size },
    ]} />, { container: mountIn() })
    await expect.poll(covered, { timeout: 30_000 }).toBeGreaterThan(5)
    await sleep(1500)
    // the control: the analysis stopped short of the bytes it waits on
    expect(covered()).toBeLessThan(20)
    const video = screen.container.querySelector('video')!
    video.currentTime = 45
    await expect.poll(() => !video.seeking && video.currentTime > 45, { timeout: 30_000 }).toBe(true)
    await screen.rerender(<MediaPlayer {...props} downloadedRanges={[
      { startByteOffset: 0, endByteOffset: Math.round(0.3 * size) },
      { startByteOffset: Math.round(0.65 * size), endByteOffset: size },
    ]} />)
    const around = () => (last()?.spans as [number, number][] | undefined)?.some(([from, to]) => from <= 46 && to >= 50) ?? false
    await expect.poll(around, { timeout: 20_000 }).toBe(true)
    await screen.unmount()
  }, 90_000)

  // player.fkn.app's url mode: each read is a download, and nothing says which bytes are already here
  it('fetches an HTTP file no more than playback alone does, analysing what playback fetched, also after a seek', async () => {
    const source = await inputToRemuxerInput({ url: new URL('/normalizer-flac.mkv', location.href).href })
    const { last } = watchWorkers()
    const analysed = (from: number, to: number) =>
      (last()?.spans as [number, number][] | undefined)?.some(([a, b]) => a <= from && b >= to) ?? false
    // paused at the start, then at 45 s, so playback reads the same bytes whether the normalizer is on or not
    const fetched = async (normalizeVolume: boolean) => {
      let bytes = 0
      const read = async (offset: number, length: number) => {
        const data = await source.read(offset, length)
        bytes += data.byteLength
        return data
      }
      const screen = await render(
        <MediaPlayer
          read={read} size={source.length} readsDownload={source.readsDownload} normalizeVolume={normalizeVolume}
          thumbnailsEnabled={false} {...playerAssets}
        />,
        { container: mountIn() },
      )
      await expect.poll(() => screen.container.querySelector('video'), { timeout: 30_000 }).not.toBeNull()
      const video = screen.container.querySelector('video')!
      const bufferedEnd = () => video.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0
      await expect.poll(bufferedEnd, { timeout: 30_000 }).toBeGreaterThan(30)
      // the control: playback has not buffered to the end, so what is analysed ahead is not the whole file
      expect(bufferedEnd()).toBeLessThan(video.duration - 10)
      if (normalizeVolume) await expect.poll(() => analysed(1, 25), { timeout: 20_000 }).toBe(true)
      video.currentTime = 45
      await expect.poll(bufferedEnd, { timeout: 30_000 }).toBeGreaterThan(video.duration - 1)
      if (normalizeVolume) await expect.poll(() => analysed(46, 55), { timeout: 20_000 }).toBe(true)
      await sleep(500)
      await screen.unmount()
      return bytes
    }
    const alone = await fetched(false)
    expect(alone).toBeGreaterThan(0)
    expect(await fetched(true)).toBe(alone)
  }, 90_000)

  it('turned on mid-play over HTTP, starts no remuxer of its own and analyses what playback fetches from then on', async () => {
    const source = await inputToRemuxerInput({ url: new URL('/normalizer-flac.mkv', location.href).href })
    const { workers, last } = watchWorkers()
    const analysed = (from: number, to: number) =>
      (last()?.spans as [number, number][] | undefined)?.some(([a, b]) => a <= from && b >= to) ?? false
    const props = {
      read: source.read, size: source.length, readsDownload: source.readsDownload, thumbnailsEnabled: false,
      ...playerAssets, autoplay: true,
    }
    const screen = await render(<MediaPlayer {...props} normalizeVolume={false} />, { container: mountIn() })
    await expect.poll(() => screen.container.querySelector('video')?.currentTime ?? 0, { timeout: 30_000 }).toBeGreaterThan(1)
    await screen.rerender(<MediaPlayer {...props} normalizeVolume />)
    // playback holds about 39 s by then, and reads on once less than 30 s of it is ahead; the audio of the fragment
    // that ends at the keyframe at 50 s ends at 49.92 s
    screen.container.querySelector('video')!.playbackRate = 4
    await expect.poll(() => analysed(41, 49.5), { timeout: 20_000 }).toBe(true)
    expect(analysed(5, 6)).toBe(false)
    expect(workers.filter(({ url }) => url.includes('libav')).length).toBe(1)
    await screen.unmount()
  }, 60_000)

  it('plays the live stage alone where this browser cannot decode the track, and stops reading', async () => {
    // the normalizer's worker in a browser whose WebCodecs decodes no audio, handed the messages that came while it
    // loaded the script
    const withoutWebCodecs = (url: string) => URL.createObjectURL(new Blob([`
      const early = []
      globalThis.onmessage = (event) => early.push(event)
      globalThis.AudioDecoder = class { static isConfigSupported = async () => ({ supported: false }) }
      await import(${JSON.stringify(new URL(url, location.href).href)})
      for (const event of early) globalThis.onmessage(event)
    `], { type: 'text/javascript' }))
    const { workers, analysis } = watchWorkers((url) => url.includes('volume-normalizer-worklet') ? withoutWebCodecs(url) : undefined)
    const routed = vi.spyOn(AudioContext.prototype, 'createMediaElementSource')
    const file = await bytesOf('/step-tone.mkv')
    const size = file.byteLength
    const read = async (offset: number, length: number) => file.slice(offset, Math.min(offset + length, size))
    const container = document.createElement('div')
    container.style.cssText = 'width: 640px; height: 360px;'
    document.body.append(container)
    const screen = await render(<MediaPlayer read={read} size={size} thumbnailsEnabled={false} {...playerAssets} autoplay />, { container })
    await expect.poll(() => analysis()?.messages.some(({ type }) => type === 'unsupported'), { timeout: 30_000 }).toBe(true)
    await expect.poll(() => analysis()!.terminated).toBe(true)
    // its remuxer goes with it, and playback's own stays
    await expect.poll(() => workers.filter(({ url, terminated }) => url.includes('libav') && terminated).length).toBe(1)
    expect(workers.filter(({ url, terminated }) => url.includes('libav') && !terminated).length).toBe(1)

    // the live stage still holds the loud seconds down
    const video = screen.container.querySelector('video')!
    const source = routed.mock.results[0]!.value as MediaElementAudioSourceNode
    const { context, routed: node } = attachVolumeNormalizer(video, playerAssets.normalizerWorkletUrl)
    const analyser = (from: AudioNode) => {
      const reading = new AnalyserNode(context, { fftSize: 4096 })
      from.connect(reading).connect(new GainNode(context, { gain: 0 })).connect(context.destination)
      return () => {
        const data = new Float32Array(reading.fftSize)
        reading.getFloatTimeDomainData(data)
        return 10 * Math.log10(data.reduce((a, v) => a + v * v, 0) / data.length)
      }
    }
    const input = analyser(source), output = analyser(await node)
    // a loud second after the 5 s the live stage learns the file's level over
    await expect.poll(() => video.currentTime, { timeout: 15_000 }).toBeGreaterThan(6)
    await expect.poll(() => video.currentTime % 3 > 2.4 && video.currentTime % 3 < 2.6, { timeout: 15_000, interval: 10 }).toBe(true)
    expect(input() - output()).toBeGreaterThan(5)
    await screen.unmount()
  }, 90_000)

  // Chrome's AudioDecoder stamps its outputs by counting samples from the first chunk, across a gap in the timestamps
  it('places decoded audio by its chunks\' timestamps, where MediaSource plays it, whatever the decoder stamps', async () => {
    const file = await bytesOf('/normalizer-aac.mkv')
    const remuxer = await makeRemuxer({
      publicPath: playerAssets.publicPath,
      workerUrl: playerAssets.libavWorkerUrl,
      workerOptions: { type: 'module' },
      length: file.byteLength,
      read: async (offset, length) => file.slice(offset, Math.min(offset + length, file.byteLength)),
    })
    const init = await remuxer.init()
    const fragments: ArrayBuffer[] = []
    for (let done = false; !done;) {
      const { data, finished } = await remuxer.read()
      fragments.push(data)
      done = finished
    }
    await remuxer.destroy()
    const track = audioTrackOf(init.data)!
    const seconds = (time: number) => init.timestampOffset + time / track.timescale
    const startOf = (fragment: ArrayBuffer) => seconds(audioSamplesOf(fragment, track)[0]?.time ?? Infinity)
    // a gap of 2 s, whether a fragment holds one or two: a gap under a second counts as silence
    const sent = fragments.filter((fragment) => startOf(fragment) < 0.5 || startOf(fragment) > 2.5)
    const samples = sent.flatMap((fragment) => audioSamplesOf(fragment, track))
    // AAC decodes 1024 frames a sample
    const frames = 1024 / track.sampleRate
    const stamped = seconds(samples.at(-1)!.time) + frames
    const counted = seconds(samples[0]!.time) + samples.length * frames
    // the control: the two ends are far enough apart to tell which one the analysis took
    expect(stamped - counted).toBeGreaterThan(0.05)

    const worker = new Worker(playerAssets.normalizerWorkletUrl, { type: 'module' })
    const messages: any[] = []
    const reply = (type: string) => new Promise<any>((resolve) => {
      const listener = ({ data }: MessageEvent) => {
        if (data.type !== type) return
        worker.removeEventListener('message', listener)
        resolve(data)
      }
      worker.addEventListener('message', listener)
    })
    worker.addEventListener('message', ({ data }) => messages.push(data))
    const { port1 } = new MessageChannel()
    worker.postMessage({ type: 'port', port: port1 }, [port1])
    worker.postMessage({ type: 'init', data: init.data, codec: init.info.output.audioMimeType })
    worker.postMessage({ type: 'run', run: 0, pts: init.timestampOffset, from: 0, start: true })
    for (const data of sent) {
      const acked = reply('ack')
      worker.postMessage({ type: 'fragment', run: 0, data }, [data])
      await acked
    }
    const ended = reply('ended')
    worker.postMessage({ type: 'end', run: 0, finished: true })
    const { spans, end } = await ended
    worker.terminate()
    expect(messages.some(({ type }) => type === 'unsupported')).toBe(false)
    // one span from the start, over the gap, to where the chunks after it say that their frames end, not where counting
    // every sample from the start does
    expect(spans).toEqual([[0, end]])
    expect(Math.abs(end - stamped)).toBeLessThan(0.002)
  }, 60_000)

  // an analysis that attaches to playback mid-run has its decoder start at whatever fragment comes next
  it('leaves out the first 50 ms of a run it joined, counted from the first fragment it was handed', async () => {
    const file = await bytesOf('/normalizer-aac.mkv')
    const remuxer = await makeRemuxer({
      publicPath: playerAssets.publicPath,
      workerUrl: playerAssets.libavWorkerUrl,
      workerOptions: { type: 'module' },
      length: file.byteLength,
      read: async (offset, length) => file.slice(offset, Math.min(offset + length, file.byteLength)),
    })
    const init = await remuxer.init()
    const fragments: ArrayBuffer[] = []
    for (let done = false; !done;) {
      const { data, finished } = await remuxer.read()
      fragments.push(data)
      done = finished
    }
    await remuxer.destroy()
    const track = audioTrackOf(init.data)!
    const from = fragments.findIndex((fragment, i) => i >= 3 && audioSamplesOf(fragment, track).length > 0)
    const first = init.timestampOffset + audioSamplesOf(fragments[from]!, track)[0]!.time / track.timescale
    // the control: the run joined well after its start
    expect(first).toBeGreaterThan(1)

    const worker = new Worker(playerAssets.normalizerWorkletUrl, { type: 'module' })
    const ended = new Promise<any>((resolve) => worker.addEventListener('message', ({ data }) => { if (data.type === 'ended') resolve(data) }))
    const { port1 } = new MessageChannel()
    worker.postMessage({ type: 'port', port: port1 }, [port1])
    worker.postMessage({ type: 'init', data: init.data, codec: init.info.output.audioMimeType })
    worker.postMessage({ type: 'run', run: 0, pts: init.timestampOffset, from: 0, start: false, join: true })
    for (const data of fragments.slice(from)) worker.postMessage({ type: 'fragment', run: 0, data }, [data])
    worker.postMessage({ type: 'end', run: 0, finished: true })
    const { spans } = await ended
    worker.terminate()
    expect(spans.length).toBe(1)
    expect(Math.abs(spans[0][0] - (first + 0.05))).toBeLessThan(0.002)
  }, 60_000)

  it('keeps waiting for the end of the file through a seek while init reads it, and analyses once it arrives', async () => {
    const file = await bytesOf('/normalizer-flac.mkv')
    const size = file.byteLength
    const read = async (offset: number, length: number) => file.slice(offset, Math.min(offset + length, size))
    const { analysis, covered, last } = watchWorkers()
    const props = { read, size, thumbnailRead: read, thumbnailsEnabled: false, ...playerAssets, autoplay: true }
    // the start of the file only: Matroska keeps its index at the end, which init reads
    const screen = await render(<MediaPlayer {...props} downloadedRanges={[{ startByteOffset: 0, endByteOffset: Math.round(0.6 * size) }]} />, { container: mountIn() })
    await expect.poll(() => analysis(), { timeout: 30_000 }).toBeDefined()
    const video = screen.container.querySelector('video')!
    await expect.poll(() => video.currentTime, { timeout: 30_000 }).toBeGreaterThan(0.5)
    video.currentTime = 20
    await sleep(1500)
    // the control: nothing could be analysed yet
    expect(covered()).toBe(0)
    await screen.rerender(<MediaPlayer {...props} downloadedRanges={[{ startByteOffset: 0, endByteOffset: size }]} />)
    await expect.poll(() => last()?.end ?? null, { timeout: 30_000 }).not.toBeNull()
    expect(analysis()!.terminated).toBe(false)
    await screen.unmount()
  }, 90_000)

  it('analyses from the start too when it begins mid-file, and learns the whole file\'s level', async () => {
    const file = await bytesOf('/step-tone.mkv')
    const size = file.byteLength
    const read = async (offset: number, length: number) => file.slice(offset, Math.min(offset + length, size))
    const { covered, last } = watchWorkers()
    const props = { read, size, thumbnailsEnabled: false, ...playerAssets, autoplay: true }
    const screen = await render(<MediaPlayer {...props} normalizeVolume={false} />, { container: mountIn() })
    await expect.poll(() => screen.container.querySelector('video'), { timeout: 30_000 }).not.toBeNull()
    const video = screen.container.querySelector('video')!
    await expect.poll(() => video.currentTime, { timeout: 30_000 }).toBeGreaterThan(0.5)
    video.currentTime = 30
    await expect.poll(() => !video.seeking && video.currentTime > 30, { timeout: 30_000 }).toBe(true)
    await screen.rerender(<MediaPlayer {...props} normalizeVolume />)
    await expect.poll(covered, { timeout: 30_000 }).toBeGreaterThan(59.9)
    // the quiet tone, about -29.8 LUFS, which a level held at -26 LUFS while the file is partly known would not be
    await expect.poll(() => last()?.normal, { timeout: 10_000 }).toBeLessThan(-28)
    await screen.unmount()
  }, 90_000)

  it('leaves the picture of a film where it is, and hands over its sound alone', async () => {
    const file = await bytesOf('/long-gop.mkv')
    const size = file.byteLength
    const { last } = watchWorkers()
    const pieces: number[] = []
    const post = Worker.prototype.postMessage
    vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (this: Worker, ...message: any[]) {
      if (message[0].type === 'fragment') pieces.push(message[0].data.byteLength)
      Reflect.apply(post, this, message)
    })
    const node = { port: { postMessage: () => {} }, context: { currentTime: 0 } } as unknown as AudioWorkletNode
    const running = startLoudnessAnalysis({
      node,
      element: document.createElement('video'),
      scriptUrl: playerAssets.normalizerWorkletUrl,
      source: {
        read: async (offset, length) => file.slice(offset, Math.min(offset + length, size)),
        length: size,
        publicPath: playerAssets.publicPath,
        libavWorkerUrl: playerAssets.libavWorkerUrl,
        audioStreamIndex: 1,
      },
    })
    try {
      await expect.poll(() => last()?.end ?? null, { timeout: 30_000 }).not.toBeNull()
      const handed = pieces.reduce((sum, piece) => sum + piece, 0)
      // 259 kB of sound beside 9.5 MB of picture
      expect(handed).toBeGreaterThan(250_000)
      expect(handed).toBeLessThan(300_000)
    } finally {
      running.stop()
    }
  }, 60_000)

  it('terminates its remuxer after one pass when audio starts past 0 s', async () => {
    const file = await bytesOf('/eac3-tone.mkv')
    const size = file.byteLength
    const { workers, analysis, last } = watchWorkers()
    const video = document.createElement('video')
    const node = { port: { postMessage: () => {} }, context: { currentTime: 0 } } as unknown as AudioWorkletNode
    const running = startLoudnessAnalysis({
      node,
      element: video,
      scriptUrl: playerAssets.normalizerWorkletUrl,
      source: {
        read: async (offset, length) => file.slice(offset, Math.min(offset + length, size)),
        length: size,
        publicPath: playerAssets.publicPath,
        libavWorkerUrl: playerAssets.libavWorkerUrl,
        audioStreamIndex: 1,
      },
    })
    try {
      const remuxers = () => workers.filter(({ url }) => url.includes('libav'))
      await expect.poll(() => last()?.end ?? null, { timeout: 30_000 }).not.toBeNull()
      // the control: transcoded E-AC-3 starts past 0 s, which used to look like a gap at 0 and re-run the whole file
      expect(last()!.spans[0][0]).toBeGreaterThan(0)
      expect(last()!.start).toBe(last()!.spans[0][0])
      await expect.poll(() => remuxers().length > 0 && remuxers()[0]!.terminated, { timeout: 10_000 }).toBe(true)
      await sleep(500)
      expect(analysis()!.messages.filter(({ type }) => type === 'ended')).toHaveLength(1)
    } finally {
      running.stop()
    }
  }, 60_000)

  it('terminates its remuxer and closes the final run when analysis starts mid-file on audio starting past 0 s', async () => {
    // sound that is transcoded starts before 0 after a jump there
    const file = await bytesOf('/normalizer-opus.webm')
    const size = file.byteLength
    const { workers, analysis, last } = watchWorkers()
    const video = document.createElement('video')
    // past CATCH_UP_SECONDS (5 s) so the first pass seeks mid-file instead of reading straight from 0
    Object.defineProperty(video, 'currentTime', { value: 8, configurable: true })
    const node = { port: { postMessage: () => {} }, context: { currentTime: 0 } } as unknown as AudioWorkletNode
    const running = startLoudnessAnalysis({
      node,
      element: video,
      scriptUrl: playerAssets.normalizerWorkletUrl,
      source: {
        read: async (offset, length) => file.slice(offset, Math.min(offset + length, size)),
        length: size,
        publicPath: playerAssets.publicPath,
        libavWorkerUrl: playerAssets.libavWorkerUrl,
        audioStreamIndex: 1,
      },
    })
    try {
      const remuxers = () => workers.filter(({ url }) => url.includes('libav'))
      await expect.poll(() => remuxers().length > 0 && remuxers()[0]!.terminated, { timeout: 30_000 }).toBe(true)
      const msgs = analysis()!.messages
      // the control: analysis actually sought mid-file first (first non-empty span starts past 5 s)
      const firstCovered = msgs.find(({ spans }) => spans?.length > 0)
      expect(firstCovered?.spans[0][0]).toBeGreaterThan(5)
      expect(last()!.spans).toHaveLength(1)
      expect(last()!.spans[0][0]).toBeGreaterThan(0)
      expect(last()!.start).toBe(last()!.spans[0][0])
      expect(last()!.end).toBeGreaterThan(11.5)
      // the final run that completed whole coverage sent `end` so the worker closed its AudioDecoder
      const lastRun = Math.max(...msgs.map((m) => (typeof m.run === 'number' ? m.run : -1)))
      expect(lastRun).toBeGreaterThanOrEqual(2)
      expect(msgs.some(({ type, run }) => type === 'ended' && run === lastRun)).toBe(true)
      await sleep(500)
      expect(analysis()!.messages.filter(({ type }) => type === 'ended').length).toBe(lastRun + 1)
    } finally {
      running.stop()
    }
  }, 60_000)

  it.each([0, 45])('reads a film with a gap of 20 s in it once, from %s s on, and learns the level of all of it', async (currentTime) => {
    const { bytes, packets, drop } = await openFilm('step-tone.mkv')
    packets.filter(({ time }) => time >= 20 && time < 40).forEach(drop)
    const { workers, analysis, last } = watchWorkers()
    const running = startLoudnessAnalysis({
      node: { port: { postMessage: () => {} }, context: { currentTime: 0 } } as unknown as AudioWorkletNode,
      element: Object.defineProperty(document.createElement('video'), 'currentTime', { value: currentTime }),
      scriptUrl: playerAssets.normalizerWorkletUrl,
      source: {
        read: async (offset, length) => bytes.slice(offset, offset + length).buffer,
        length: bytes.length,
        publicPath: playerAssets.publicPath,
        libavWorkerUrl: playerAssets.libavWorkerUrl,
        audioStreamIndex: 1,
      },
    })
    try {
      await expect.poll(() => workers.find(({ url }) => url.includes('libav'))?.terminated, { timeout: 10_000 }).toBe(true)
      // away from the start one that reads nothing, one from where the viewer is, and one from the start up to there
      expect(analysis()!.messages.filter(({ type }) => type === 'ended')).toHaveLength(currentTime ? 3 : 1)
      // a level held at -26 LUFS while the file is partly known would be over the quiet tone, about -29.8
      expect(last()!.normal).toBeLessThan(-28)
    } finally {
      running.stop()
    }
  }, 30_000)

  it('ignores stale fragments and duplicate end messages after a run ends', async () => {
    const file = await bytesOf('/normalizer-aac.mkv')
    const remuxer = await makeRemuxer({
      publicPath: playerAssets.publicPath,
      workerUrl: playerAssets.libavWorkerUrl,
      workerOptions: { type: 'module' },
      length: file.byteLength,
      read: async (offset, length) => file.slice(offset, Math.min(offset + length, file.byteLength)),
    })
    const init = await remuxer.init()
    const first = await remuxer.read()
    await remuxer.destroy()

    const worker = new Worker(playerAssets.normalizerWorkletUrl, { type: 'module' })
    const errors: unknown[] = []
    worker.addEventListener('error', (event) => errors.push(event))
    const reply = (type: string, run: number) => new Promise<any>((resolve) => {
      const listener = ({ data }: MessageEvent) => {
        if (data.type !== type || data.run !== run) return
        worker.removeEventListener('message', listener)
        resolve(data)
      }
      worker.addEventListener('message', listener)
    })
    try {
      const { port1 } = new MessageChannel()
      worker.postMessage({ type: 'port', port: port1 }, [port1])
      worker.postMessage({ type: 'init', data: init.data, codec: init.info.output.audioMimeType })
      worker.postMessage({ type: 'run', run: 0, pts: init.timestampOffset, from: 0, start: true })
      const ack0 = reply('ack', 0)
      worker.postMessage({ type: 'fragment', run: 0, data: first.data.slice(0) })
      await ack0
      const end0 = reply('ended', 0)
      worker.postMessage({ type: 'end', run: 0, finished: false })
      await end0
      // stale fragment and duplicate end for the already-ended run must not crash the worker
      worker.postMessage({ type: 'fragment', run: 0, data: first.data.slice(0) })
      const dupEnd0 = reply('ended', 0)
      worker.postMessage({ type: 'end', run: 0, finished: false })
      await dupEnd0
      // a subsequent run still succeeds cleanly
      worker.postMessage({ type: 'run', run: 1, pts: init.timestampOffset, from: 0, start: true })
      const ack1 = reply('ack', 1)
      worker.postMessage({ type: 'fragment', run: 1, data: first.data.slice(0) })
      const res = await ack1
      expect(res.spans.length).toBeGreaterThan(0)
      expect(errors).toEqual([])
    } finally {
      worker.terminate()
    }
  }, 60_000)
})

describe('the analysis, stopped', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('leaves the sound to the live stage when its decoder cannot be loaded', async () => {
    const { analysis } = watchWorkers()
    const postMessage = vi.fn()
    startLoudnessAnalysis({
      node: { port: { postMessage }, context: { currentTime: 0 } } as unknown as AudioWorkletNode,
      element: document.createElement('video'),
      scriptUrl: playerAssets.normalizerWorkletUrl,
      // no script, so no worker comes of it. For a missing file Vite's server gives the page
      source: { read: async () => new ArrayBuffer(0), length: 1, publicPath: playerAssets.publicPath, libavWorkerUrl: '/favicon.ico', audioStreamIndex: 1 },
    })
    await expect.poll(() => analysis()!.terminated).toBe(true)
    expect(postMessage).toHaveBeenLastCalledWith({ analysis: null })
  })

  // React's StrictMode runs an effect, cleans it up and runs it again at once, which stops the first analysis here
  it('ends a remuxer that was still starting when it was stopped', async () => {
    const { workers } = watchWorkers()
    const node = { port: { postMessage: () => {} }, context: { currentTime: 0 } } as unknown as AudioWorkletNode
    const analysis = startLoudnessAnalysis({
      node,
      element: document.createElement('video'),
      scriptUrl: playerAssets.normalizerWorkletUrl,
      source: {
        read: async () => new ArrayBuffer(0),
        length: 1,
        publicPath: playerAssets.publicPath,
        libavWorkerUrl: playerAssets.libavWorkerUrl,
        audioStreamIndex: 1,
      },
    })
    analysis.stop()
    const remuxers = () => workers.filter(({ url }) => url.includes('libav'))
    // the control: its worker was started
    await expect.poll(() => remuxers().length).toBe(1)
    await expect.poll(() => remuxers()[0]!.terminated, { timeout: 10_000 }).toBe(true)
  }, 30_000)
})
