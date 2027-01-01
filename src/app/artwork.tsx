import type { RemuxerInput } from '@banou/media-player'

import type { Access } from './files'
import type { Media } from './library'
import type { HdrTransfer } from '../lib/engine/hdr-video'

import { useEffect, useRef, useState } from 'react'
import { Check, Clapperboard, Disc3, Link2, Play, Unplug } from 'lucide-react'

import { hasDecoder, libavPath, libavWorkerUrl } from '../asset-urls'
import { hdrFilter } from '../lib/engine/hdr-video'
import { isGecko } from '../lib/engine/picture-in-picture'
import { resolveFile } from './files'
import { hdrTransfer } from './hdr'
import { extension, timeLabel } from './library'
import { readTags } from './music'
import { useApp } from './workspace'

type Preview = { image?: string, duration?: number, unavailable?: boolean }

const snapshot = (source: CanvasImageSource, width: number, height: number, hdr?: HdrTransfer) => {
  if (!width || !height) return
  const canvas = document.createElement('canvas')
  const scale = Math.min(420 / width, 310 / height, 1)
  canvas.width = width * scale
  canvas.height = height * scale
  const context = canvas.getContext('2d')!
  const sdr = hdr && hdrFilter(hdr)
  if (sdr) {
    document.body.append(sdr.holder)
    context.filter = sdr.filter
  }
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  sdr?.holder.remove()
  return canvas.toDataURL('image/webp', 0.8)
}

const nativePreview = (file: File, audio?: boolean, hdr?: HdrTransfer) => new Promise<Preview>(resolve => {
  const video = document.createElement('video')
  const url = URL.createObjectURL(file)
  const finish = (result: Preview) => {
    clearTimeout(timeout)
    video.onerror = video.onloadedmetadata = video.onseeked = null
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
    resolve(result)
  }
  const timeout = setTimeout(() => finish({}), 4500)
  video.muted = true
  video.playsInline = true
  video.preload = 'metadata'
  video.onerror = () => finish({})
  video.onloadedmetadata = () => {
    const duration = video.duration
    if (!Number.isFinite(duration) || !duration) return finish({})
    if (audio || !video.videoWidth) return finish({ duration })
    video.currentTime = Math.min(duration * 0.18, 90)
    // `seeked` can come before the picture, and a busy Chrome then drew nothing (2 of 48 cards, 2026-12-22)
    const shown = new Promise(resolve => video.requestVideoFrameCallback(resolve))
    video.onseeked = () => void shown.then(() => finish({ image: snapshot(video, video.videoWidth, video.videoHeight, hdr), duration }))
      .catch(() => finish({ duration }))
  }
  video.src = url
})

const keyframe = async (source: RemuxerInput, signal: AbortSignal) => {
  signal.throwIfAborted()
  const publicPath = await libavPath()
  signal.throwIfAborted()
  let left = Infinity
  const { makeThumbnailer } = await import('libav-wasm')
  const reader = await makeThumbnailer({
    publicPath, workerUrl: libavWorkerUrl, workerOptions: { type: 'module' }, length: source.length,
    read: (offset, size) => {
      signal.throwIfAborted()
      if ((left -= size) < 0) throw new Error('Too far')
      return source.read(offset, size)
    },
  })
  const decode = async () => {
    signal.throwIfAborted()
    const { duration, indexes } = await reader.init()
    const place = Math.min(duration * 0.18, 90)
    // a film that was cut off has no index, and some are read from their start to the place then, 200 MB at 40 Mbit/s
    left = 32 << 20
    const picture = await reader.readKeyframe(indexes.find(({ timestamp }) => timestamp >= place)?.timestamp ?? place).catch(() => {
      left = Infinity
      return reader.readKeyframe(0)
    })
    const bitmap = await createImageBitmap(new Blob([picture], { type: 'image/png' }))
    try { return { image: snapshot(bitmap, bitmap.width, bitmap.height), duration } }
    finally { bitmap.close() }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([decode(), new Promise<Preview>(resolve => { timer = setTimeout(() => resolve({}), 8000) })])
  } finally {
    clearTimeout(timer)
    reader.worker.terminate()
  }
}

const preview = async (item: Media, access: Access, signal: AbortSignal): Promise<Preview> => {
  const local = await resolveFile(item, access).catch(() => null)
  signal.throwIfAborted()
  if (!local) return { unavailable: true }
  if (item.audio) {
    const tags = await readTags(local.file, true).catch(() => null)
    if (tags?.cover) {
      const bitmap = await createImageBitmap(tags.cover)
      try { return { image: snapshot(bitmap, bitmap.width, bitmap.height), duration: tags.song.duration } }
      finally { bitmap.close() }
    }
    if (tags?.song.duration) return { duration: tags.song.duration }
  }
  signal.throwIfAborted()
  // Firefox copies an HDR picture with the values of the file, which look gray, and does not tell that it is one
  const hdr = !item.audio && isGecko() ? await hdrTransfer(local.file) : undefined
  const result = await nativePreview(local.file, item.audio, hdr)
  if (result.image || item.audio || !hasDecoder) return result
  return keyframe(local.source, signal).catch(() => result)
}

// Several shelves can show the same title. Limit active decoders and keep only small, session-only previews.
const cache = new Map<string, Promise<Preview>>()
const jobs = new Set<() => void>()
let busy = 0
const pump = () => {
  while (jobs.size && busy < 2) {
    const next = jobs.values().next().value!
    jobs.delete(next)
    next()
  }
}

const usePreview = (item: Media, access?: Access) => {
  const ref = useRef<HTMLSpanElement>(null)
  const [result, setResult] = useState<Preview>()
  useEffect(() => {
    setResult(undefined)
    if (!access || item.missing || item.url) return
    let active = true
    const load = () => {
      if (!active) return
      let task = cache.get(item.id)
      if (!task) {
        busy++
        // WebKit stops allowing reads from picked files before pagehide, even while the worker is starting.
        const controller = new AbortController()
        const stop = () => { jobs.clear(); controller.abort() }
        window.addEventListener('beforeunload', stop)
        task = preview(item, access, controller.signal).catch(() => ({})).finally(() => {
          window.removeEventListener('beforeunload', stop)
          busy--
          pump()
        })
        if (cache.size >= 160) cache.delete(cache.keys().next().value!)
        cache.set(item.id, task)
      }
      void task.then(value => {
        if (active) setResult(value)
        if (value.unavailable) cache.delete(item.id)
      })
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        observer.disconnect()
        jobs.add(load)
        pump()
      }
    }, { rootMargin: '90px' })
    observer.observe(ref.current!)
    return () => { active = false; observer.disconnect(); jobs.delete(load) }
  }, [item.id, item.missing, access])
  return { ref, result }
}

export const Artwork = ({ item, compact = false, id }: { item: Media, compact?: boolean, id?: string }) => {
  const { access, history, playback } = useApp()
  const handle = access.get(item.folder ?? item.id)
  const { ref, result } = usePreview(item, handle)
  const progress = history[item.id]
  const unavailable = item.missing ? 'Missing' : ((!item.url && !handle) || result?.unavailable) && 'Reconnect'
  const duration = progress?.duration || result?.duration
  const Icon = item.url ? Link2 : item.audio ? Disc3 : Clapperboard
  const playing = playback.current === item.id
  return (
    <span className={'art' + (item.audio ? ' record' : '')} ref={ref} id={id}>
      {result?.image ? <img src={result.image} alt="" /> : <Icon size={compact ? 20 : 36} strokeWidth={1.3} />}
      {!compact && !result?.image && !item.audio && !item.url && <span className="format">{extension(item.name)}</span>}
      {!compact && !!duration && Number.isFinite(duration) && <span className="duration">{timeLabel(duration)}</span>}
      {progress?.finished && <span className="finished" title="Watched"><Check size={13} /></span>}
      {unavailable && <span className="unavailable" title={unavailable}><Unplug size={16} />{!compact && unavailable}</span>}
      {progress?.time > 0 && progress.duration > 0 && !progress.finished &&
        <span className="progress" style={{ width: Math.min(100, progress.time / progress.duration * 100) + '%' }} />}
      <span className="art-play" data-current={playing}><Play size={compact ? 16 : 22} fill="currentColor" /></span>
    </span>
  )
}
