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

const waitForUpdate = (sourceBuffer: SourceBuffer) =>
  new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      sourceBuffer.removeEventListener('updateend', onEnd)
      sourceBuffer.removeEventListener('abort', onEnd)
      sourceBuffer.removeEventListener('error', onError)
    }
    const onEnd = () => { cleanup(); resolve() }
    const onError = (ev: Event) => { cleanup(); reject(labelledError('The browser rejected a media segment', undefined, { cause: ev })) }
    sourceBuffer.addEventListener('updateend', onEnd, { once: true })
    sourceBuffer.addEventListener('abort', onEnd, { once: true })
    sourceBuffer.addEventListener('error', onError, { once: true })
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

  return { appendBuffer, unbufferRange, endOfStream, setDuration, newRun }
}
