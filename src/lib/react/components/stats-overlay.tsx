/// <reference types="@emotion/react/types/css-prop" />
import type { PlayerMedia } from '../media'

import { useEffect, useState } from 'react'
import { css } from '@emotion/react'
import { X } from 'lucide-react'

import { decoderOf } from '../../engine/media-details'
import { usePlayer } from '../player'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'

const style = css`
  position: absolute;
  top: 12px;
  left: 12px;
  z-index: 4;
  min-width: 240px;
  max-width: min(340px, calc(100% - 24px));
  padding: 10px 12px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 6px;
  background: rgba(20, 20, 20, 0.86);
  color: #f4f4f5;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;

  .stats-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 6px;
    font-weight: 600;
  }

  .stats-close {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: rgba(255, 255, 255, 0.78);
    cursor: pointer;

    &:hover {
      background: rgba(255, 255, 255, 0.14);
      color: #fff;
    }

    svg {
      width: 14px;
      height: 14px;
    }
  }

  .stats-row {
    display: flex;
    justify-content: space-between;
    gap: 12px;

    > span:first-of-type {
      color: rgba(255, 255, 255, 0.65);
      white-space: nowrap;
    }

    > span:last-of-type {
      text-align: right;
      overflow-wrap: anywhere;
    }
  }
`

type StatsSnapshot = {
  resolution: string
  viewport: string
  codecs: string
  rate: string
  frames: string
  buffer: string
  decode: string
}

const bufferedAheadOf = (media: PlayerMedia): number => {
  const ranges = media.buffered
  if (!ranges?.length) return 0
  const now = media.currentTime
  for (let i = 0; i < ranges.length; i++) {
    const start = ranges.start(i)
    const end = ranges.end(i)
    if (start <= now && now <= end) return Math.max(0, end - now)
  }
  return 0
}

/** Live monochrome diagnostics overlay showing playback resolution, codecs, frame drops, buffer, and decode path. */
export const StatsOverlay = ({ activeLayer }: { activeLayer?: string }) => {
  const { format } = useLabels()
  const player = usePlayer()
  const statsOverlay = usePlayer((state) => state.statsOverlay)
  const details = usePlayer((state) => state.details)
  const frameRate = usePlayer((state) => state.frameRate)
  const [decoder, setDecoder] = useState<string>()
  const [snapshot, setSnapshot] = useState<StatsSnapshot | null>(null)

  const visible = !!statsOverlay?.visible

  useEffect(() => {
    setDecoder(undefined)
    if (!visible || !details) return
    let cancelled = false
    void decoderOf(details, frameRate).then((value) => {
      if (!cancelled) setDecoder(value)
    }, () => {})
    return () => { cancelled = true }
  }, [visible, details, frameRate])

  useEffect(() => {
    if (!visible) return
    const sample = () => {
      const media = player.target?.media as (HTMLVideoElement | PlayerMedia | undefined)
      if (!media) {
        setSnapshot(null)
        return
      }
      const isVideo = typeof media === 'object' && media !== null && 'videoWidth' in media && 'getVideoPlaybackQuality' in media
      const videoEl = isVideo ? (media as HTMLVideoElement) : undefined
      const width = videoEl ? videoEl.videoWidth : (details?.width ?? 0)
      const height = videoEl ? videoEl.videoHeight : (details?.height ?? 0)
      const viewW = videoEl ? videoEl.clientWidth : 0
      const viewH = videoEl ? videoEl.clientHeight : 0
      const quality = videoEl && typeof videoEl.getVideoPlaybackQuality === 'function'
        ? videoEl.getVideoPlaybackQuality()
        : undefined
      const codecs = [details?.videoCodec, details?.sound?.codec].filter(Boolean).join(' / ') || '-'
      const fpsText = frameRate ? `${frameRate.toFixed(2)} fps` : '-'
      const ahead = bufferedAheadOf(media)
      const decodeParts = [decoder ? format(decoder === 'graphics card' ? LABELS.graphicsCard : LABELS.processor) : '-']
      if (activeLayer) decodeParts.push(activeLayer)
      setSnapshot({
        resolution: `${width}x${height}${details?.hdr ? ' HDR' : ''}`,
        viewport: viewW && viewH ? `${viewW}x${viewH}` : '-',
        codecs,
        rate: `${fpsText} @ ${(media.playbackRate ?? 1).toFixed(2)}x`,
        frames: quality ? `${quality.droppedVideoFrames} / ${quality.totalVideoFrames}` : '-',
        buffer: `${ahead.toFixed(1)} s`,
        decode: decodeParts.join(' + '),
      })
    }
    sample()
    const timer = setInterval(sample, 500)
    return () => clearInterval(timer)
  }, [visible, player, details, frameRate, decoder, activeLayer, format])

  if (!statsOverlay?.visible || !snapshot) return null

  const rows: readonly [string, string][] = [
    ['Resolution', snapshot.resolution],
    ['Viewport', snapshot.viewport],
    ['Codecs', snapshot.codecs],
    ['Rate', snapshot.rate],
    ['Dropped', snapshot.frames],
    ['Buffer', snapshot.buffer],
    ['Decode', snapshot.decode],
  ]

  return (
    <div className='stats-overlay' css={style} role='region' aria-label={format(LABELS.statsForNerds)}>
      <div className='stats-head'>
        <span>{format(LABELS.statsForNerds)}</span>
        <button
          type='button'
          className='stats-close'
          aria-label={format(LABELS.off)}
          onClick={statsOverlay.toggle}
        >
          <X aria-hidden='true' />
        </button>
      </div>
      {rows.map(([label, value]) => (
        <div key={label} className='stats-row'>
          <span>{label}</span>
          <span>{value}</span>
        </div>
      ))}
    </div>
  )
}
