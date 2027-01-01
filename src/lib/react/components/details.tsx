import type { MediaDetails } from '../../engine/media-details'

import { useEffect, useState } from 'react'

import { decoderOf } from '../../engine/media-details'
import { usePlayer } from '../player'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import { MenuPage, MenuSwitch } from './menu'

/** The names people know the formats by, from FFmpeg's. */
const FORMATS: Readonly<Record<string, string>> = {
  h264: 'H.264', hevc: 'HEVC', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', mpeg2video: 'MPEG-2', mpeg4: 'MPEG-4',
  aac: 'AAC', opus: 'Opus', flac: 'FLAC', ac3: 'Dolby Digital', eac3: 'Dolby Digital Plus',
}

/** What the media holds and who decodes it, a row for each thing that is known. */
export const DetailsPage = ({ details, onBack }: { details: MediaDetails, onBack: () => void }) => {
  const { format, number } = useLabels()
  const frameRate = usePlayer((state) => state.frameRate)
  const statsOverlay = usePlayer((state) => state.statsOverlay)
  const [decoder, setDecoder] = useState<Awaited<ReturnType<typeof decoderOf>>>()

  useEffect(() => {
    let dropped = false
    decoderOf(details, frameRate).then((decoder) => { if (!dropped) setDecoder(decoder) }, () => {})
    return () => { dropped = true }
  }, [details, frameRate])

  const channels = (count: number) => {
    if (count === 1) return format(LABELS.mono)
    if (count === 2) return format(LABELS.stereo)
    if (count === 6) return '5.1'
    if (count === 8) return '7.1'
    return format(LABELS.channels, { count: number(count) })
  }

  const { width, height, hdr, videoCodec, sound } = details
  const rows = [
    [LABELS.picture, `${width} × ${height}${hdr ? ', HDR' : ''}`],
    [LABELS.frameRate, frameRate && format(LABELS.perSecond, { rate: number(frameRate, { maximumFractionDigits: 2 }) })],
    [LABELS.videoFormat, videoCodec && FORMATS[videoCodec]],
    [LABELS.sound, sound && [FORMATS[sound.codec], channels(sound.channels)].filter(Boolean).join(', ')],
    [LABELS.decodedBy, decoder && format(decoder)],
  ] as const

  return (
    <MenuPage title={format(LABELS.details)} onBack={onBack}>
      {rows.map(([label, value]) => value ? (
        <div key={label} className='no-hover'>
          <div>{format(label)}</div>
          <div><span className='secondary' dir='auto'>{value}</span></div>
        </div>
      ) : null)}
      {statsOverlay ? (
        <MenuSwitch label={format(LABELS.statsForNerds)} on={statsOverlay.visible} onChange={() => statsOverlay.toggle()} />
      ) : null}
    </MenuPage>
  )
}
