import type { WantedLines } from './playback'

import { convertToBlob } from '@banou/ponyfill/canvas'

import { RETRY_AFTER_MS, terminateRemuxer } from './playback'
import { isBusy } from '../utils/source'

/** A preview the generator made, covering `startTime` up to `endTime`. An empty `url` is a gap with no preview. */
export type GeneratedThumbnail = { url: string, startTime: number, endTime: number }

/**
 * One seekbar preview a caller supplies, as a url or as the image itself.
 *
 * A `blob` is decoded and painted onto a canvas rather than shown through an object url, so it works
 * under a CSP whose `img-src` refuses `blob:`. `url` is typed on the blob form only so either form can
 * be read as `thumbnail.url`.
 */
export type ThumbnailImage = GeneratedThumbnail | { blob: Blob, url?: undefined, startTime: number, endTime: number }

export type ThumbnailGeneratorOptions = {
  publicPath: string
  workerUrl: string
  length: number
  /** The same reader playback uses, so generation shares its fetch order rather than competing. */
  read: (offset: number, size: number) => Promise<ArrayBuffer>
  onThumbnails: (thumbnails: GeneratedThumbnail[]) => void
  /** Whether each read is a download. Then a film without an index gets no previews, since each of them takes many reads. */
  readsDownload?: boolean
  /** Whether the film needs the source for itself. Meanwhile only the preview the viewer points at is made. */
  filling?: () => boolean
  /** The subtitle lines that the film lacks, undefined for none. They go before the previews that wait. */
  lines?: () => WantedLines | undefined
  /** Ends it while it is still being made, which takes as long as the file takes to answer. After that `destroy` does. */
  signal?: AbortSignal
  /** Seconds between thumbnails. Widened automatically on long content to stay under MAX_THUMBNAILS. */
  interval?: number
  width?: number
}

const INTERVAL = 5
// the interval widens on long content rather than paying thousands of decodes and blobs
const MAX_THUMBNAILS = 500
const WIDTH = 320
// avio reads up to bufferSize past the slot span, so require that margin
const READAHEAD = 1_000_000
const MAX_ATTEMPTS = 3
/** How many seconds before its film an index may end where a read is a download, and still count as one of all keyframes. */
const UNLISTED = 60
// a keyframe decode can hang without ever settling
const KEYFRAME_TIMEOUT = 10_000
/** How often a wait for the film looks whether that is over, or whether it lacks lines. */
export const FILLING_POLL = 100
/**
 * How much more of the file has to become readable before the index is walked again.
 *
 * An index is only as complete as the bytes behind it, and over a torrent those arrive for minutes
 * after the player starts. Re-walking on every range change would demux the file over and over; a
 * multiplier makes the number of walks logarithmic in the file size instead, so a download that
 * starts at 2% re-indexes around eight times on its way to whole rather than hundreds.
 */
const REINDEX_GROWTH = 1.5
/** And never re-walk for a trickle, however early. */
const REINDEX_MIN_BYTES = 4_000_000
/**
 * A bound on the re-walk, because this one holds the worker.
 *
 * The walk at boot can hang without costing anything that was working: there are no previews yet. A
 * re-walk is different, since the pump waits for it, so a reader that stops answering would take
 * the previews the current index CAN still produce down with it. Longer than a keyframe decode
 * because a walk reads far more of the file.
 */
const REINDEX_TIMEOUT = 30_000

/** Rejects when `task` takes longer. The timer ends with the task, since by `filling` it keeps the player, video and all, in memory. */
const within = <T>(ms: number, task: Promise<T>) => new Promise<T>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timed out')), ms)
  task.then(resolve, reject).finally(() => clearTimeout(timer))
})

/** Notes what a read failed with. One that never ends keeps this in memory, so nothing of the player is within its reach. */
const note = (last: { failure?: unknown }) => (failure: unknown) => {
  last.failure = failure
  throw failure
}

export type ThumbnailGenerator = {
  /**
   * Report which byte ranges are readable, none twice. Called with no argument when the whole file is.
   *
   * The first report is taken for what was readable as the generator was made, so make that one first even if more has
   * arrived since.
   */
  update: (ranges?: [number, number][]) => void
  /**
   * Where the viewer is pointing, so that preview is decoded next. `undefined` when they stop.
   *
   * Only the slot covering `time` jumps the queue, and only for as long as it is still waiting, so
   * this moves one preview forward rather than re-ordering the run. Everything behind it keeps the
   * order it was claimed in and carries on the moment the jumped slot is done.
   *
   * It cannot interrupt a decode that has already started, so the wait is the tail of the one in
   * flight and not the whole backlog.
   */
  prioritize: (time: number | undefined) => void
  destroy: () => void
}

export const createThumbnailGenerator = async (options: ThumbnailGeneratorOptions): Promise<ThumbnailGenerator> => {
  const { publicPath, workerUrl, length, read, onThumbnails, readsDownload = false, filling, lines, signal, width = WIDTH } = options
  // of a read for the index, then for the preview being made
  const last: { failure?: unknown } = {}
  let reading: WantedLines | undefined
  // a thumbnailer, not a remuxer: readKeyframe seeks backward, which an output muxer cannot follow
  const { makeThumbnailer } = await import('libav-wasm')
  const remuxer = await makeThumbnailer({
    publicPath,
    workerUrl,
    workerOptions: { type: 'module' },
    length,
    read: async (offset, size) => {
      // lines take many reads: the film goes before each of them, and the next jump ends them
      const wanted = reading
      while (wanted && wanted === lines?.() && filling?.()) await new Promise((resolve) => setTimeout(resolve, FILLING_POLL))
      if (wanted && wanted !== lines?.()) throw new Error('Cancelled')
      return read(offset, size).catch(note(last))
    },
  })
  const end = () => terminateRemuxer(remuxer)
  signal?.addEventListener('abort', end)
  // init and the index walk both throw on a file that is not readable yet, so the worker must go too
  try {
    signal?.throwIfAborted()
    const metadata = await remuxer.init()
    // the index ends at a read that failed, and is walked again only once more of the file has become readable
    if (isBusy(last.failure)) throw last.failure
    const duration = metadata.duration
    const interval = Math.max(options.interval ?? INTERVAL, duration / MAX_THUMBNAILS)

    type Slot = { timestamp: number, endTime: number, startByte: number, endByte: number, done: boolean, attempts: number }
    let slots: Slot[] = []

    /**
     * The slot list for one index, which is only ever as complete as the bytes it was built from.
     *
     * libav walks the clusters it can read and stops, WITHOUT failing: on a file whose first tenth is
     * readable it reports a single keyframe and a correct duration, because the duration comes from
     * the header. A transport stream names no more than that either. So behind an index that ends early the
     * slots stand at fixed times, and libav looks for a keyframe at each once all of the file can be read.
     */
    const buildSlots = (indexes: typeof metadata.indexes): Slot[] => {
      const built: Slot[] = []
      for (const [i, index] of indexes.entries()) {
        const last = built.at(-1)
        if (last && index.timestamp - last.timestamp < interval) continue
        built.push({
          timestamp: index.timestamp,
          endTime: duration,
          startByte: index.pos,
          endByte: Math.min((indexes[i + 1]?.pos ?? length) + READAHEAD, length),
          done: false,
          attempts: 0,
        })
      }
      const listed = built.at(-1)?.timestamp ?? -interval
      // the last of several keyframes can last for more than an interval, and one alone is no index
      if (duration - listed > (readsDownload ? UNLISTED : interval * (built.length > 1 ? 3 : 1.5))) {
        for (let timestamp = listed + interval; timestamp < duration; timestamp += interval) {
          // the start is read for the film as well
          built.push({ timestamp, endTime: duration, startByte: 0, endByte: length, done: readsDownload && timestamp > 0, attempts: 0 })
        }
      }
      for (const [i, slot] of built.entries()) slot.endTime = built[i + 1]?.timestamp ?? Math.max(duration, slot.timestamp + interval)
      return built
    }

    let { indexes } = metadata
    slots = buildSlots(indexes)

    let thumbnails: GeneratedThumbnail[] = []
    let destroyed = false

    /*
     * Slots claimed for decoding but not yet started, in the order they were claimed.
     *
     * A promise chain used to be this queue, which fixed the running order at the moment each slot
     * was chained on and left nothing a hover could reach: the preview under the pointer waited
     * behind every slot already queued, which on a long file is the rest of the run. The order is
     * the same, it is just held somewhere a pick can look into.
     */
    const pending: Slot[] = []
    let running = false
    /** Where the pointer is on the seekbar, or undefined when it is off it. */
    let priorityTime: number | undefined

    /**
     * How much of the file was readable when the current index was built.
     *
     * Negative until the first update, which establishes it: the boot walk has happened against
     * those ranges, so they are the baseline rather than a reason to walk again.
     */
    let indexedBytes = -1
    let reindexWanted = false
    /** The ranges last reported, so a walk deferred behind a decode can still claim against them. */
    let lastRanges: [number, number][] | undefined

    /*
     * The slot to decode next: the one under the pointer when it is still waiting, else the oldest claim, which leaves
     * the source to the film while that needs it.
     *
     * Requiring the slot to COVER the time is what keeps this a single jump rather than a re-sort
     * around the cursor. Once that slot is decoded nothing covers the pointer any more, so the very
     * next pick is the oldest claim again and the sequential walk carries on where it left off.
     */
    const nextIndex = () => {
      const at = priorityTime
      if (at !== undefined) {
        const hit = pending.findIndex(({ timestamp, endTime }) => timestamp <= at && at < endTime)
        if (hit >= 0) return hit
      }
      return !pending.length || filling?.() ? -1 : 0
    }

    // the slider assumes a gapless storyboard, so gaps get sentinels the UI hides
    const emit = () => {
      const display: GeneratedThumbnail[] = []
      for (const [i, t] of thumbnails.entries()) {
        if (t.startTime - (display.at(-1)?.endTime ?? 0) > 0.01) {
          display.push({ url: '', startTime: display.at(-1)?.endTime ?? 0, endTime: t.startTime })
        }
        display.push(t)
        const next = thumbnails[i + 1]
        if (next && next.startTime - t.endTime > 0.01) {
          display.push({ url: '', startTime: t.endTime, endTime: next.startTime })
        }
      }
      const tailEnd = display.at(-1)?.endTime ?? 0
      if (duration - tailEnd > 0.01) display.push({ url: '', startTime: tailEnd, endTime: duration })
      onThumbnails(display)
    }

    const decode = async (slot: Slot) => {
      if (destroyed) return
      const png = await within(KEYFRAME_TIMEOUT, remuxer.readKeyframe(slot.timestamp))
      const bitmap = await createImageBitmap(new Blob([png], { type: 'image/png' }))
      const canvas = new OffscreenCanvas(width, Math.max(1, Math.round(bitmap.height * (width / bitmap.width))))
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      bitmap.close()
      const blob = await convertToBlob(canvas, { type: 'image/webp', quality: 0.7 })
      if (destroyed) return
      thumbnails = [...thumbnails, { url: URL.createObjectURL(blob), startTime: slot.timestamp, endTime: slot.endTime }]
        .sort((a, b) => a.startTime - b.startTime)
      emit()
    }

    const holds = (ranges: [number, number][] | undefined, startByte: number, endByte: number) =>
      !ranges || ranges.some(([from, to]) => from <= startByte && endByte <= to)

    /** Whether the stretch with those lines can be read. Not where the index does not reach: FFmpeg would read all before it. */
    const isReadable = ({ from, to }: WantedLines) => {
      const start = indexes.findLast(({ timestamp }) => timestamp <= from)
      const end = indexes.findIndex(({ timestamp }) => timestamp > to - 0.01)
      return indexedBytes >= 0 && end >= 0
        && holds(lastRanges, start?.pos ?? 0, Math.min((indexes[end + 1]?.pos ?? length) + READAHEAD, length))
    }

    // one at a time, because there is one wasm worker behind them all
    const work = (task: Promise<unknown>, wanted?: WantedLines) => {
      running = true
      reading = wanted
      void task.finally(() => {
        running = false
        pump()
      })
    }

    const pump = () => {
      if (running || destroyed) return
      /*
       * A deferred index walk goes first.
       *
       * There is one worker behind both, and a walk started while a decode holds it would have them
       * interleaved on the same demuxer. Taking it here means the walk happens at the one moment
       * nothing else is using it, and it happens BEFORE the next decode so that decode comes from
       * the new slot list rather than the stale one.
       */
      if (reindexWanted) {
        reindexWanted = false
        const ranges = lastRanges
        work(reindex(readableBytes(ranges)).then(() => claimReadable(ranges)))
        return
      }
      const wanted = lines?.()
      if (wanted && !filling?.() && isReadable(wanted)) {
        work(within(KEYFRAME_TIMEOUT, remuxer.readLines(wanted.from, wanted.to)).then(wanted.give, () => wanted.give()), wanted)
        return
      }
      const next = nextIndex()
      if (next < 0) return
      const slot = pending.splice(next, 1)[0]!
      last.failure = undefined
      work(decode(slot).catch(async () => {
        // a server that is busy says nothing of the preview
        if (!isBusy(last.failure)) slot.attempts += 1
        // left claimable again, so a later `update` retries it
        slot.done = slot.attempts >= MAX_ATTEMPTS
        if (!last.failure || slot.done) return
        claim(slot)
        await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS))
      }))
    }

    const claim = (slot: Slot) => {
      slot.done = true
      pending.push(slot)
      pump()
    }

    /**
     * Walk the index again now that more of the file can be read, and keep what is already drawn.
     *
     * A preview survives if its slot survives, which is why the previous timestamps are matched
     * rather than the list being thrown away: the first slot is almost always still the first slot,
     * and re-decoding it would throw away work and flicker the seekbar for no reason. What DOES
     * change is its endTime, since a slot that used to run to the end of the file now runs only as
     * far as the neighbour the new index revealed.
     */
    const reindex = async (readable: number) => {
      try {
        const next = await within(REINDEX_TIMEOUT, remuxer.init())
        if (destroyed) return
        indexedBytes = readable
        indexes = next.indexes
        const rebuilt = buildSlots(indexes)
        if (!rebuilt.length) return

        const drawn = new Map(thumbnails.map((t) => [t.startTime, t]))
        for (const slot of rebuilt) {
          if (drawn.has(slot.timestamp)) slot.done = true
        }
        slots = rebuilt
        // a preview whose slot is gone is no longer addressable, and its blob would leak
        const kept = new Set(rebuilt.map((slot) => slot.timestamp))
        for (const t of thumbnails) if (!kept.has(t.startTime)) URL.revokeObjectURL(t.url)
        thumbnails = rebuilt
          .filter((slot) => drawn.has(slot.timestamp))
          .map((slot) => ({ url: drawn.get(slot.timestamp)!.url, startTime: slot.timestamp, endTime: slot.endTime }))
        // anything claimed against the old list is stale, and the update below re-claims from the new one
        pending.length = 0
        emit()
      } catch {
        // an index that could not be re-read leaves the old one in place, and the next update retries
      }
    }

    // counted, since the end of a file can arrive before what is in front of it
    const readableBytes = (ranges?: [number, number][]) =>
      ranges ? ranges.reduce((sum, [from, to]) => sum + to - from, 0) : length

    const claimReadable = (ranges?: [number, number][]) => {
      for (const slot of slots) {
        if (slot.done) continue
        if (holds(ranges, slot.startByte, slot.endByte)) claim(slot)
      }
    }

    emit()
    // the film can be done with the source, or lack lines, at any time
    const polling = setInterval(pump, FILLING_POLL)

    return {
      update: (ranges) => {
        if (destroyed) return
        lastRanges = ranges
        const readable = readableBytes(ranges)
        if (indexedBytes < 0) indexedBytes = readable
        else {
          const grown = readable >= Math.max(indexedBytes * REINDEX_GROWTH, indexedBytes + REINDEX_MIN_BYTES)
          // and one last walk when the file becomes whole, so a finished download is fully indexed
          const whole = readable >= length && indexedBytes < length
          if (grown || whole) reindexWanted = true
        }
        claimReadable(ranges)
        // claims first, so a walk that has to wait for a decode does not hold up the previews that
        // the current index can already produce
        pump()
      },
      prioritize: (time) => {
        if (destroyed) return
        priorityTime = time
        if (time === undefined || readsDownload) return
        // a film can last longer than it says, or not say how long it lasts
        for (let timestamp = slots.at(-1)?.endTime ?? 0; timestamp <= time; timestamp += interval) {
          slots.push({ timestamp, endTime: timestamp + interval, startByte: 0, endByte: length, done: false, attempts: 0 })
        }
        if (indexedBytes >= 0) claimReadable(lastRanges)
      },
      destroy: () => {
        destroyed = true
        clearInterval(polling)
        pending.length = 0
        for (const t of thumbnails) URL.revokeObjectURL(t.url)
        thumbnails = []
        end()
      },
    }
  } catch (error) {
    end()
    throw error
  } finally {
    signal?.removeEventListener('abort', end)
  }
}
