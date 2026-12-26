import { labelledError } from '../labels'

// appendBuffer and remove must never overlap an in-flight update, so every op goes through one chain

export type TimeRange = { index: number, start: number, end: number }

export const getTimeRanges = (sourceBuffer: SourceBuffer): TimeRange[] =>
  Array(sourceBuffer.buffered.length)
    .fill(undefined)
    .map((_, index) => ({
      index,
      start: sourceBuffer.buffered.start(index),
      end: sourceBuffer.buffered.end(index),
    }))

/** Settles at `updateend`, which follows an `error` too: left alone, the next update would take that one for its own. */
const waitForUpdate = (sourceBuffer: SourceBuffer) =>
  new Promise<void>((resolve, reject) => {
    let refusal: Event | undefined
    const onError = (event: Event) => { refusal = event }
    sourceBuffer.addEventListener('error', onError)
    sourceBuffer.addEventListener('updateend', () => {
      sourceBuffer.removeEventListener('error', onError)
      if (refusal) reject(labelledError('The browser rejected a media segment', undefined, { cause: refusal }))
      else resolve()
    }, { once: true })
  })

export const updateSourceBuffer = (sourceBuffer: SourceBuffer, mediaSource: MediaSource) => {
  let chain: Promise<unknown> = Promise.resolve()
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = chain.then(task, task)
    chain = run.catch(() => {})
    return run as Promise<T>
  }

  /** `type` tells that this and what follows is of another type, which starts with its init segment. */
  const appendBuffer = (buffer: ArrayBuffer | Uint8Array, type?: string) =>
    enqueue(() => {
      if (type) sourceBuffer.changeType(type)
      sourceBuffer.appendBuffer(buffer as BufferSource)
      return waitForUpdate(sourceBuffer)
    })

  const unbufferRange = (start: number, end: number) =>
    enqueue(() => {
      if (start >= end) return Promise.resolve()
      sourceBuffer.remove(start, end)
      return waitForUpdate(sourceBuffer)
    })

  /**
   * endOfStream throws mid-update and is undone by the next remove(), so the caller re-arms it.
   * `allowed` is asked when the call reaches the front of the queue, not when it is queued.
   */
  const endOfStream = (allowed = () => true) =>
    enqueue(async () => {
      if (mediaSource.readyState !== 'open' || sourceBuffer.updating || !allowed()) return
      try { mediaSource.endOfStream() } catch {}
    })

  const setDuration = (seconds: number) =>
    enqueue(async () => {
      if (mediaSource.readyState !== 'open' || sourceBuffer.updating) return
      // refused below what is buffered
      try { mediaSource.duration = seconds } catch {}
    })

  /**
   * Has the browser forget where the last fragment ended, before the first one of a new run. Firefox and Chrome drop what
   * follows a jump up to the next keyframe, also when that first fragment brought its own (measured in Firefox 151 to 159
   * and Chrome 151, 2026-12-22).
   */
  const newRun = () =>
    enqueue(async () => {
      if (mediaSource.readyState === 'open' && !sourceBuffer.updating) sourceBuffer.abort()
    })

  /**
   * Appends the first fragment of a new run, whose pictures begin at `from`, right behind loaded ones. Its sound begins a little before them, 0.1 s
   * in most films, and Chromium takes the loaded pictures away from there on without a word (151 and 158, 2026-12-26). So that sound goes in alone.
   */
  const appendBehind = (buffer: ArrayBuffer, from: number) =>
    enqueue(async () => {
      try {
        sourceBuffer.appendWindowEnd = from
        sourceBuffer.appendBuffer(buffer)
        await waitForUpdate(sourceBuffer)
        // this also opens the window again
        sourceBuffer.abort()
        sourceBuffer.appendWindowStart = from
        sourceBuffer.appendBuffer(buffer)
        await waitForUpdate(sourceBuffer)
      } finally {
        // refused once the element has failed
        try { Object.assign(sourceBuffer, { appendWindowStart: 0, appendWindowEnd: Infinity }) } catch {}
      }
    })

  return { appendBuffer, unbufferRange, endOfStream, setDuration, newRun, appendBehind }
}
