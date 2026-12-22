import type { VideoInfo } from 'libav-wasm'

import { mapToSdr } from './yuv-renderer'

const BT2020_TO_BT709 = `
  1.660491 -0.5876411 -0.0728499 0 0
  -0.1245505 1.1328999 -0.0083494 0 0
  -0.0181508 -0.1005789 1.1187297 0 0
  0 0 0 1 0`

const svg = (name: string, attributes: Record<string, string>, ...children: Element[]) => {
  const element = document.createElementNS('http://www.w3.org/2000/svg', name)
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value)
  element.append(...children)
  return element
}

/** What libav calls the two brightness curves of HDR video, PQ and HLG. */
export type HdrTransfer = 'smpte2084' | 'arib-std-b67'

/** What turns the values of an HDR file into SDR: `filter`, for CSS and for a canvas, works while `holder` is in the page. */
export const hdrFilter = (transfer: HdrTransfer) => {
  // one entry per 8-bit value, which is all a filter is given
  const curve = Array.from({ length: 256 }, (_, i) => mapToSdr(i / 255, i / 255, i / 255, transfer === 'smpte2084' ? 1 : 2, false)[0]).join(' ')
  const id = 'hdr-' + Math.random().toString(36).slice(2)
  const holder = svg('svg', { width: '0', height: '0', 'aria-hidden': 'true' },
    svg('filter', { id, x: '0', y: '0', width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB' },
      svg('feComponentTransfer', {},
        ...['feFuncR', 'feFuncG', 'feFuncB'].map(channel => svg(channel, { type: 'table', tableValues: curve }))),
      svg('feColorMatrix', { values: BT2020_TO_BT709, 'color-interpolation-filters': 'linearRGB' })))
  ;(holder as SVGSVGElement).style.position = 'absolute'
  return { holder, filter: `url("#${id}")` }
}

/** Firefox loses most frames to the filter when it has no GPU, which its name for the driver gives away. */
const hasGpu = () => {
  const gl = document.createElement('canvas').getContext('webgl')
  const driver = gl?.getParameter(gl.RENDERER)
  gl?.getExtension('WEBGL_lose_context')?.loseContext()
  return !/llvmpipe/.test(driver)
}

/**
 * Shows HDR video as SDR in Firefox on Linux, which paints PQ and HLG values as if they were sRGB: white is 148 of 255
 * and everything looks dark and gray (151 to 161, 2026-12-21). Chromium and WebKit always convert, and so do Firefox's
 * development builds on an HDR screen.
 *
 * An SVG filter on the element does it, so Firefox still turns, sizes and times the frames. What copies the picture off
 * the element gets the file's values, and has to draw them through `video.dataset.hdrFilter`.
 */
export const showHdrAsSdr = (video: HTMLVideoElement, { colorTransfer, fps }: VideoInfo) => {
  if (colorTransfer !== 'smpte2084' && colorTransfer !== 'arib-std-b67') return () => {}
  if (!/X11;.*Firefox/.test(navigator.userAgent) || matchMedia('(video-dynamic-range: high)').matches || !hasGpu()) return () => {}

  const { holder, filter: entry } = hdrFilter(colorTransfer)
  video.after(holder)
  video.dataset.hdrFilter = entry
  // also takes over from an earlier start on this element, since two of these make everything white
  video.style.filter = `${entry} ${video.style.filter.replace(/none|url\("#hdr-\w+"\)/g, '')}`
  const release = () => {
    video.removeEventListener('timeupdate', check)
    if (video.dataset.hdrFilter === entry) delete video.dataset.hdrFilter
    video.style.filter = video.style.filter.replace(entry, '')
    holder.remove()
  }
  // With the GPU switched off in Firefox's settings the driver keeps its name, and only the frames lost tell: 140 of 196 in
  // a 1080p window. With it on, 2 in 100, but more in a film's first seconds and while the window is covered. So it takes
  // 5 bad seconds, after 3 to settle, all with the focus. A small picture loses nothing, so a larger one is judged again.
  let from = 0
  let width = video.clientWidth
  let start = { totalVideoFrames: 0, droppedVideoFrames: 0 }
  const check = () => {
    const now = video.getVideoPlaybackQuality()
    if (video.clientWidth > width || (from < Infinity && !document.hasFocus())) {
      from = now.totalVideoFrames
      width = video.clientWidth
    }
    const seconds = (now.totalVideoFrames - from) / (fps || 24)
    if (seconds < 3) start = now
    if (seconds < 8) return
    from = Infinity
    if (now.droppedVideoFrames - start.droppedVideoFrames > (now.totalVideoFrames - start.totalVideoFrames) / 4) release()
  }
  video.addEventListener('timeupdate', check)
  return release
}
