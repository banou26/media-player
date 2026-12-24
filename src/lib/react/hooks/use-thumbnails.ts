import type { GeneratedThumbnail, ThumbnailGenerator, ThumbnailGeneratorOptions } from '../../engine'
import type { DownloadedRange } from '../source-feature'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { createThumbnailGenerator } from '../../engine'
import { FILLING_POLL } from '../../engine/thumbnails'

// backs off because each failed init costs a wasm worker
const RETRY_DELAY = 5_000
const MAX_RETRY_DELAY = 60_000
// libav-wasm's thumbnailer starts with a read of this much from offset 0
const HEAD_BYTES = 1_000_000

const holdsHead = (ranges: [number, number][] | undefined, length: number) =>
  !ranges || ranges.some(([start, end]) => start <= 0 && end >= Math.min(HEAD_BYTES, length))

export type UseSeekThumbnailsOptions = {
  /** Optional alongside `length`/`read`: with no bytes there is nothing to generate from. */
  publicPath: string | undefined
  workerUrl: string | undefined
  length: number | undefined
  read: ((offset: number, size: number) => Promise<ArrayBuffer>) | undefined
  /** When omitted the whole file is treated as readable, which is the case for a local file. */
  downloadedRanges?: DownloadedRange[]
  readsDownload?: ThumbnailGeneratorOptions['readsDownload']
  /**
   * Whether the film needs the source for itself. Meanwhile nothing is read, but for the preview the viewer points at. Not
   * asked where there are `downloadedRanges`, which cost the film nothing.
   */
  filling?: () => boolean
  /** The subtitle lines that the film lacks, undefined for none. They are read before the previews that wait. */
  lines?: ThumbnailGeneratorOptions['lines']
}

export type SeekThumbnails = {
  thumbnails: GeneratedThumbnail[]
  /**
   * Where the viewer is pointing on the seekbar, so that preview is decoded next.
   *
   * Stable for the life of the hook, so it can be published to the store once and called from a
   * pointermove without re-rendering anything. A no-op on a source that brings its own storyboard.
   */
  requestThumbnail: (time: number | undefined) => void
}

export const useSeekThumbnails = ({
  publicPath, workerUrl, length, read, downloadedRanges, readsDownload, filling, lines,
}: UseSeekThumbnailsOptions): SeekThumbnails => {
  const [thumbnails, setThumbnails] = useState<GeneratedThumbnail[]>([])
  const generatorRef = useRef<ThumbnailGenerator | null>(null)
  const readRef = useRef(read)
  readRef.current = read

  const ranges = useMemo(
    () => downloadedRanges?.map(({ startByteOffset, endByteOffset }) => [startByteOffset, endByteOffset] as [number, number]),
    // a streaming consumer changes the array identity every tick, so compare contents
    [downloadedRanges?.map(({ startByteOffset, endByteOffset }) => `${startByteOffset}-${endByteOffset}`).join(',')],
  )
  const rangesRef = useRef(ranges)
  rangesRef.current = ranges
  const heldRef = useRef(filling)
  heldRef.current = ranges ? undefined : filling
  const linesRef = useRef(lines)
  linesRef.current = lines
  const pointedRef = useRef<number>(undefined)
  const retryOnHead = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (!length || !read || !publicPath || !workerUrl) return
    const closing = new AbortController()
    const { signal } = closing
    let generator: ThumbnailGenerator | null = null
    let retry: ReturnType<typeof setTimeout> | undefined
    let delay = RETRY_DELAY
    const held = () => heldRef.current?.() ?? false
    const boot = () => {
      retryOnHead.current = null
      if (pointedRef.current === undefined && held()) {
        retry = setTimeout(boot, FILLING_POLL)
        return
      }
      const { current: readable } = rangesRef
      const early = !holdsHead(readable, length)
      createThumbnailGenerator({
        publicPath,
        workerUrl,
        length,
        read: (offset, size) => readRef.current!(offset, size),
        onThumbnails: (next) => { if (!signal.aborted) setThumbnails(next) },
        readsDownload,
        filling: held,
        lines: () => linesRef.current?.(),
        signal,
      }).then((created) => {
        if (signal.aborted) {
          created.destroy()
          return
        }
        generator = created
        generatorRef.current = created
        created.prioritize(pointedRef.current)
        created.update(readable)
        created.update(rangesRef.current)
      }, () => {
        if (signal.aborted) return
        retry = setTimeout(boot, delay)
        delay = Math.min(delay * 2, MAX_RETRY_DELAY)
        // A reopened torrent refuses the head until the engine reports its pieces, so a boot that began before
        // the head was readable goes again as soon as it is. Only that boot: any other failure keeps the backoff.
        if (!early) return
        const again = () => {
          clearTimeout(retry)
          boot()
        }
        if (holdsHead(rangesRef.current, length)) again()
        else retryOnHead.current = again
      })
    }
    boot()
    return () => {
      closing.abort()
      retryOnHead.current = null
      clearTimeout(retry)
      generatorRef.current = null
      generator?.destroy()
      setThumbnails([])
    }
  }, [length, publicPath, workerUrl])

  useEffect(() => {
    generatorRef.current?.update(ranges)
    if (length && holdsHead(ranges, length)) retryOnHead.current?.()
  }, [ranges])

  const requestThumbnail = useCallback((time: number | undefined) => {
    pointedRef.current = time
    generatorRef.current?.prioritize(time)
  }, [])

  return { thumbnails, requestThumbnail }
}
