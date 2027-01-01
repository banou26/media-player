import { pictures, scaleIn } from './picture'
import { drawSimpleCueBox } from './subtitle-draw'
import { softwareSurfaces, turnedSize, videoSize } from './video-surface'

export type SnapshotOptions = {
  video: HTMLVideoElement
  /** Active visible VideoLayer canvas (e.g. Anime4K or Deband), composited instead of the raw video element when visible. */
  layerCanvas?: HTMLCanvasElement | null
  /** Subtitle container element whose visible canvases and DOM cue overlay are drawn when `includeSubtitles` is true. */
  subtitleContainer?: HTMLElement | null
  includeSubtitles?: boolean
}

const pad2 = (value: number) => String(Math.floor(Math.max(0, value))).padStart(2, '0')

/** Formats a safe PNG filename like `Movie - 00-12-34.png`. */
export const snapshotFilename = (title?: string, seconds = 0): string => {
  const input = title ?? 'frame'
  let cleaned = ''
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    cleaned += code < 32 || '<>:"/\\|?*'.includes(input[i]!) ? ' ' : input[i]!
  }
  const safeTitle = cleaned.replace(/\s+/g, ' ').trim().slice(0, 100) || 'frame'
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  return `${safeTitle} - ${pad2(hours)}-${pad2(minutes)}-${pad2(secs)}.png`
}

const drawSubtitleLayer = (
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  video: HTMLVideoElement,
  subtitleContainer: HTMLElement,
) => {
  const hasPicture = pictures.has(video)
  const fit = (sourceWidth: number, sourceHeight: number) => {
    if (!hasPicture) return { x: 0, y: 0, width, height }
    const scale = scaleIn({ width, height }, { width: sourceWidth, height: sourceHeight })
    const left = width - sourceWidth * scale
    const top = height - sourceHeight * scale
    return { x: left / 2, y: top / 2, width: sourceWidth * scale, height: sourceHeight * scale }
  }

  for (const canvas of subtitleContainer.querySelectorAll('canvas')) {
    if (canvas.hidden || canvas.style.display === 'none' || 'pending' in canvas.dataset) continue
    if (canvas.width <= 0 || canvas.height <= 0) continue
    const box = fit(canvas.width, canvas.height)
    context.drawImage(canvas, box.x, box.y, box.width, box.height)
  }

  const cueBox = subtitleContainer.querySelector('.subtitle-cues-box') as HTMLElement | null
  if (!cueBox) return
  const layerRect = subtitleContainer.getBoundingClientRect()
  if (layerRect.width > 0 && layerRect.height > 0) {
    drawSimpleCueBox(context, fit(layerRect.width, layerRect.height), layerRect, cueBox)
  }
}

/** Captures the current video frame (with picture rotation/mirror and optional subtitles) as a PNG `Blob`. */
export const captureSnapshot = (options: SnapshotOptions): Promise<Blob> => {
  const { video, layerCanvas, subtitleContainer, includeSubtitles = false } = options
  const raw = videoSize(video)
  if (raw.width <= 0 || raw.height <= 0) return Promise.reject(new Error('No video frame available'))
  const picture = pictures.get(video)
  const out = turnedSize(raw, picture?.turn)
  const canvas = Object.assign(video.ownerDocument.createElement('canvas'), { width: out.width, height: out.height })
  const context = canvas.getContext('2d')
  if (!context) return Promise.reject(new Error('Could not create snapshot canvas'))

  const source = layerCanvas && !layerCanvas.hidden && layerCanvas.width > 0 && layerCanvas.height > 0
    ? layerCanvas
    : (softwareSurfaces.get(video) ?? video)

  context.filter = video.dataset.hdrFilter ?? 'none'
  if (picture) {
    context.translate(out.width / 2, out.height / 2)
    context.rotate(picture.turn * Math.PI / 180)
    context.scale(picture.mirror ? -1 : 1, 1)
    context.drawImage(source, -raw.width / 2, -raw.height / 2, raw.width, raw.height)
    context.resetTransform()
  } else {
    context.drawImage(source, 0, 0, out.width, out.height)
  }
  context.filter = 'none'

  if (includeSubtitles && subtitleContainer) {
    drawSubtitleLayer(context, out.width, out.height, video, subtitleContainer)
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('Could not encode snapshot'))
    }, 'image/png')
  })
}

/** Triggers a browser download for a captured snapshot PNG. */
export const downloadSnapshot = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob)
  const link = Object.assign(document.createElement('a'), { href: url, download: filename })
  link.style.display = 'none'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
