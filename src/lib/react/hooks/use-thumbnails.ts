import type { GeneratedThumbnail, ThumbnailGenerator } from '../../engine'
import type { DownloadedRange } from '../source-feature'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { createThumbnailGenerator } from '../../engine'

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
}

export type SeekThumbnails = {
  thumbnails: GeneratedThumbnail[]
  /**
   * Where the viewer is pointing on the seekbar, so that preview is decoded next.
   *
   * Stable for the life of the hook, so it can be published to the store once and called from a
   * pointermove without re-rendering anything. A no-op until the generator boots, and on a source
   * that brings its own storyboard.
   */
  requestThumbnail: (time: number | undefined) => void
}

export const useSeekThumbnails = ({
  publicPath, workerUrl, length, read, downloadedRanges,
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
  const retryOnHead = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (!length || !read || !publicPath || !workerUrl) return
    let cancelled = false
    let generator: ThumbnailGenerator | null = null
    let retry: ReturnType<typeof setTimeout> | undefined
    let delay = RETRY_DELAY
    const boot = () => {
      retryOnHead.current = null
      const { current: readable } = rangesRef
      const early = !holdsHead(readable, length)
      createThumbnailGenerator({
        publicPath,
        workerUrl,
        length,
        read: (offset, size) => readRef.current!(offset, size),
        onThumbnails: (next) => { if (!cancelled) setThumbnails(next) },
      }).then((created) => {
        if (cancelled) {
          created.destroy()
          return
        }
        generator = created
        generatorRef.current = created
        created.update(readable)
        created.update(rangesRef.current)
      }, () => {
        if (cancelled) return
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
      cancelled = true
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
    generatorRef.current?.prioritize(time)
  }, [])

  return { thumbnails, requestThumbnail }
}
