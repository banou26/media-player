/// <reference types="@emotion/react/types/css-prop" />
import { useRef, useEffect } from 'react'
import { css } from '@emotion/react'

import { usePlayer } from '../player'
import { useDragValue } from '../hooks/use-drag-value'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'

const style = css`
display: flex;
align-items: center;
justify-content: center;
flex-direction: column;
width: 100%;

.playback-slider {
  display: flex;
  align-items: center;

  padding: 8px 4px;
  margin: 0 2px;
  /* a finger needs a 44px band to press, so the padding grows while the track stays 3px */
  @media (pointer: coarse) {
    padding: 20px 8px;
  }

  cursor: pointer;

  outline: none;
  &:focus-visible {
    outline: 2px solid #fff;
    outline-offset: -3px;
    border-radius: 4px;
  }

  > div {
    position: relative;

    background: #ccc;
    border-radius: 4px;

    width: 120px;
    max-width: 100%;
    height: 3px;
    @media (min-width: 768px) {
      height: 4px;
    }
  }

  .playback-handle {
    position: absolute;


    background: #ffffff;
    border-radius: 50%;
    transform: translateX(-50%);
    pointer-events: none;

    width: 10px;
    height: 10px;
    top: -3.5px;
    @media (min-width: 768px) {
      width: 12px;
      height: 12px;
      top: -4px;
    }
  }

  @media (forced-colors: active) {
    > div { background: CanvasText !important; }
    .playback-handle { background: Highlight; }
  }
}
`

export const PlaybackSlider = () => {
  const player = usePlayer()
  const { format, number } = useLabels()
  const playbackRate = usePlayer((state) => state.playbackRate)
  const sliderRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)

  const MIN_RATE = 0.25
  const MAX_RATE = 4.0
  const RANGE = MAX_RATE - MIN_RATE

  const roundToStep = (value: number, step: number = 0.05): number =>
    Number((Math.round(value / step) * step).toFixed(2))

  const clampRate = (rate: number): number =>
    Math.min(MAX_RATE, Math.max(MIN_RATE, rate))

  const roundedRate = clampRate(roundToStep(playbackRate || 1))

  const getHandlePosition = (rate: number): number =>
    Math.max(0, Math.min(100, ((rate - MIN_RATE) / RANGE) * 100))

  // the inverse of getHandlePosition, measured across the track rather than the padded row
  const getPlaybackRateFromFraction = (fraction: number): number => clampRate(roundToStep(MIN_RATE + (fraction * RANGE)))

  const step = (direction: 1 | -1) => player.setPlaybackRate(clampRate(roundToStep(roundedRate + direction * 0.05)))
  const text = format(LABELS.speed, { rate: number(roundedRate, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })

  const { handlers } = useDragValue({
    ref: trackRef,
    onChange: (fraction) => player.setPlaybackRate(getPlaybackRateFromFraction(fraction)),
    slider: { label: format(LABELS.playbackSpeed), min: MIN_RATE, max: MAX_RATE, now: roundedRate, text, onStep: step },
  })

  const handleWheel = (e: WheelEvent) => {
    e.preventDefault()
    step(e.deltaY < 0 ? 1 : -1)
  }

  useEffect(() => {
    const slider = sliderRef.current
    if (slider) {
      slider.addEventListener('wheel', handleWheel, { passive: false })
    }
    return () => {
      if (slider) {
        slider.removeEventListener('wheel', handleWheel)
      }
    }
  }, [playbackRate])

  const handlePosition = getHandlePosition(roundedRate)
  const fillColor = '#fff'
  const emptyColor = '#3A3A3A'

  return (
    <div css={style}>
      <div>
        {text}
      </div>
      <div
        className="playback-slider"
        ref={sliderRef}
        {...handlers}
      >
        <div
          ref={trackRef}
          style={{
            background: `linear-gradient(to right,
              ${fillColor} 0% ${handlePosition}%,
              ${emptyColor} ${handlePosition}% 100%
            )`
          }}
        >
          <div
            className="playback-handle"
            style={{
              left: `${handlePosition}%`
            }}
          />
        </div>
      </div>
    </div>
  )
}

export default PlaybackSlider
