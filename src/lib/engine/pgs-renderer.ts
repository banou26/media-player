import type { PgsDisplaySet } from './pgs'

import { createPgsPacketParser, findPgsDisplaySet, parseSupFile } from './pgs'

export type PgsSubtitleRendererOptions = {
  video: HTMLVideoElement
  container: HTMLElement
  /** Optional module worker URL for `pgs-worker.ts`. Falls back to main-thread parsing if unavailable. */
  workerUrl?: string
  /** Initial timing offset in seconds (positive delays subtitles). */
  offset?: number
}

export type PgsSubtitleRenderer = ReturnType<typeof createPgsSubtitleRenderer>

type WorkerResponse =
  | { type: 'display-sets', id: number, sets: PgsDisplaySet[] }
  | { type: 'display-set', id: number, set: PgsDisplaySet }

const SYNC_EVENTS = ['loadedmetadata', 'timeupdate', 'seeking', 'seeked', 'ratechange', 'pause', 'play'] as const

const copyBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

/**
 * Renders Blu-ray PGS/SUP bitmap subtitles onto a dedicated `<canvas class='pgs-canvas'>` inside `container`.
 * Uses a Web Worker when available, falling back automatically to main-thread parsing if worker startup fails.
 */
export const createPgsSubtitleRenderer = (options: PgsSubtitleRendererOptions) => {
  const { video, container, workerUrl } = options
  const canvas = video.ownerDocument.createElement('canvas')
  canvas.className = 'pgs-canvas'
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none;'
  container.append(canvas)
  const context = canvas.getContext('2d')
  const scratch = video.ownerDocument.createElement('canvas')
  const scratchContext = scratch.getContext('2d')

  let sets: PgsDisplaySet[] = []
  let lastIndex = -1
  let offset = Number.isFinite(options.offset) ? options.offset! : 0
  let visible = true
  let destroyed = false
  let generation = 0
  let rvfcHandle: number | undefined
  let worker: Worker | null = null
  let fallbackParser: ReturnType<typeof createPgsPacketParser> | null = null
  let pendingSup: Uint8Array | null = null
  let pendingPackets: Array<{ pts: number, bytes: Uint8Array }> = []
  let workerReady = false
  const MAX_PENDING_PACKETS = 128

  const clearCanvas = () => {
    if (context && canvas.width > 0 && canvas.height > 0) {
      context.clearRect(0, 0, canvas.width, canvas.height)
    }
  }

  const drawSet = (set: PgsDisplaySet) => {
    if (!context || !scratchContext) return
    if (canvas.width !== set.width || canvas.height !== set.height) {
      canvas.width = set.width
      canvas.height = set.height
    } else {
      context.clearRect(0, 0, canvas.width, canvas.height)
    }
    for (const comp of set.compositions) {
      if (comp.width <= 0 || comp.height <= 0) continue
      if (scratch.width !== comp.width || scratch.height !== comp.height) {
        scratch.width = comp.width
        scratch.height = comp.height
      } else {
        scratchContext.clearRect(0, 0, comp.width, comp.height)
      }
      const pixels = comp.rgba.buffer instanceof ArrayBuffer
        ? (comp.rgba as Uint8ClampedArray<ArrayBuffer>)
        : new Uint8ClampedArray(comp.rgba)
      scratchContext.putImageData(new ImageData(pixels, comp.width, comp.height), 0, 0)
      context.drawImage(scratch, comp.x, comp.y)
    }
  }

  const renderNow = () => {
    if (destroyed || !visible || !sets.length) {
      if (lastIndex !== -1) {
        clearCanvas()
        lastIndex = -1
      }
      return
    }
    const time = (video.currentTime || 0) - offset
    const idx = findPgsDisplaySet(sets, time)
    if (idx === lastIndex) return
    lastIndex = idx
    if (idx < 0) clearCanvas()
    else drawSet(sets[idx]!)
  }

  const insertSet = (set: PgsDisplaySet) => {
    if (!sets.length || set.pts >= sets[sets.length - 1]!.pts) {
      sets.push(set)
    } else {
      let lo = 0
      let hi = sets.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (sets[mid]!.pts <= set.pts) lo = mid + 1
        else hi = mid
      }
      sets.splice(lo, 0, set)
      if (lo <= lastIndex) lastIndex = -1
    }
    renderNow()
  }

  const useFallback = () => {
    if (worker) {
      worker.terminate()
      worker = null
    }
    fallbackParser ??= createPgsPacketParser()
    if (pendingSup) {
      const bytes = pendingSup
      pendingSup = null
      sets = parseSupFile(bytes)
      lastIndex = -1
      renderNow()
    }
    if (pendingPackets.length) {
      const packets = pendingPackets
      pendingPackets = []
      for (const { pts, bytes } of packets) {
        const set = fallbackParser.pushPacket(pts, bytes)
        if (set) insertSet(set)
      }
    }
  }

  const ensureWorker = (): Worker | null => {
    if (worker || fallbackParser || typeof Worker === 'undefined') return worker
    try {
      const instance = workerUrl
        ? new Worker(workerUrl, { type: 'module' })
        : new Worker(new URL('./pgs-worker.ts', import.meta.url), { type: 'module' })
      instance.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
        if (destroyed || worker !== instance) return
        if (!workerReady) {
          workerReady = true
          pendingPackets = []
        }
        const data = event.data
        if (data?.type === 'display-sets') {
          if (data.id !== generation) return
          pendingSup = null
          sets = data.sets
          lastIndex = -1
          renderNow()
        } else if (data?.type === 'display-set') {
          if (data.id !== generation) return
          insertSet(data.set)
        }
      })
      instance.addEventListener('error', () => {
        if (!destroyed && worker === instance) useFallback()
      })
      worker = instance
    } catch {
      fallbackParser = createPgsPacketParser()
    }
    return worker
  }

  const hasRvfc = typeof video.requestVideoFrameCallback === 'function'
  const tickRvfc = () => {
    rvfcHandle = undefined
    if (destroyed) return
    renderNow()
    if (hasRvfc && !video.paused) {
      rvfcHandle = video.requestVideoFrameCallback(tickRvfc)
    }
  }
  const onEvent = () => {
    renderNow()
    if (hasRvfc && !video.paused && rvfcHandle === undefined && !destroyed) {
      rvfcHandle = video.requestVideoFrameCallback(tickRvfc)
    }
  }
  for (const type of SYNC_EVENTS) video.addEventListener(type, onEvent)
  if (hasRvfc && !video.paused) rvfcHandle = video.requestVideoFrameCallback(tickRvfc)

  const loadSup = (bytes: Uint8Array) => {
    if (destroyed) return
    pendingPackets = []
    sets = []
    lastIndex = -1
    clearCanvas()
    const id = ++generation
    const activeWorker = ensureWorker()
    if (activeWorker) {
      pendingSup = bytes
      const buffer = copyBuffer(bytes)
      activeWorker.postMessage({ type: 'reset' })
      activeWorker.postMessage({ type: 'load-sup', id, buffer }, [buffer])
    } else {
      pendingSup = null
      sets = parseSupFile(bytes)
      renderNow()
    }
  }

  const pushPacket = (ptsSeconds: number, bytes: Uint8Array) => {
    if (destroyed) return
    const activeWorker = ensureWorker()
    if (activeWorker) {
      if (!workerReady && pendingPackets.length < MAX_PENDING_PACKETS) {
        pendingPackets.push({ pts: ptsSeconds, bytes })
      }
      const buffer = copyBuffer(bytes)
      activeWorker.postMessage({ type: 'push-packet', id: generation, pts: ptsSeconds, buffer }, [buffer])
    } else {
      fallbackParser ??= createPgsPacketParser()
      const set = fallbackParser.pushPacket(ptsSeconds, bytes)
      if (set) insertSet(set)
    }
  }

  const setOffset = (seconds: number) => {
    const next = Number.isFinite(seconds) ? seconds : 0
    if (next === offset) return
    offset = next
    lastIndex = -1
    renderNow()
  }

  const setVisible = (next: boolean) => {
    visible = next
    canvas.style.display = next ? '' : 'none'
    lastIndex = -1
    renderNow()
  }

  const clear = () => {
    generation++
    pendingSup = null
    pendingPackets = []
    sets = []
    lastIndex = -1
    clearCanvas()
    if (worker) worker.postMessage({ type: 'reset' })
    fallbackParser?.reset()
  }

  const destroy = () => {
    if (destroyed) return
    destroyed = true
    if (rvfcHandle !== undefined && typeof video.cancelVideoFrameCallback === 'function') {
      video.cancelVideoFrameCallback(rvfcHandle)
    }
    for (const type of SYNC_EVENTS) video.removeEventListener(type, onEvent)
    if (worker) {
      worker.terminate()
      worker = null
    }
    fallbackParser = null
    pendingSup = null
    pendingPackets = []
    sets = []
    canvas.remove()
  }

  return {
    canvas,
    loadSup,
    pushPacket,
    setOffset,
    setVisible,
    clear,
    destroy,
  }
}
