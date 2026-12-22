/// <reference types="@emotion/react/types/css-prop" />
import { useRef, useEffect } from 'react'
import { css } from '@emotion/react'

import { TooltipDisplay } from './tooltip-display'
import { LABELS } from '../../labels'
import { usePlayer } from '../player'
import { useLabels } from '../labels'
import { stepVolume } from '../shortcuts'
import { useDragValue } from '../hooks/use-drag-value'
import { logToLinearVolume } from '../../utils/volume-utils'

const style = css`
  display: flex;
  align-items: center;

  padding: 16px 4px;
  margin: 0 2px;
  /* a finger needs a 44px band to press, so the padding grows while the track stays 3px */
  @media (pointer: coarse) {
    padding: 22px 4px;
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

    /* drawn over the film, whatever colours the system wants for a page */
    forced-color-adjust: none;

    width: 80px;
    height: 3px;
    /* the control bar has under 360px to fit every button once the slider is always open, so the
       track lends some of its length back on a phone and takes it again on anything wider */
    @media (pointer: coarse) {
      width: 64px;
    }
    @media (pointer: coarse) and (min-width: 768px) {
      width: 80px;
    }
  }

  .volume-handle {
    position: absolute;
    top: -3.5px;

    background: #ffffff;
    border-radius: 50%;
    transform: translateX(-50%);
    pointer-events: none;

    width: 10px;
    height: 10px;
  }
`

type VolumeSliderType = {
  value: number
  onChange: (v: number) => void
}

export const VolumeSlider = ({ value, onChange }: VolumeSliderType) => {
  const player = usePlayer()
  const { format, number } = useLabels()
  const volume = usePlayer((state) => state.volume)
  const muted = usePlayer((state) => state.muted)

  const sliderRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)

  const percent = Math.round(muted ? 0 : logToLinearVolume(volume) * 100)
  const text = number(percent / 100, { style: 'percent' })

  // the padded row owns the gesture, but the fraction is measured across the track the handle draws in
  const { handlers } = useDragValue({
    ref: trackRef,
    onChange,
    slider: { label: format(LABELS.volume), min: 0, max: 100, now: percent, text, onStep: (direction) => stepVolume(player, direction) },
  })

  useEffect(() => {
    const slider = sliderRef.current
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault()
      stepVolume(player, e.deltaY < 0 ? 1 : -1)
    }
    slider?.addEventListener('wheel', handleWheel, { passive: false })
    return () => slider?.removeEventListener('wheel', handleWheel)
  }, [player])

  const fillPercent = value * 100
  const fillColor = '#fff'
  const emptyColor = '#3A3A3A'

  return (
    <TooltipDisplay
      id='volume-slider'
      text={
        <div
          ref={sliderRef}
          css={style}
          {...handlers}
        >
          <div
            ref={trackRef}
            style={{
              background: `linear-gradient(to right,
                ${fillColor} 0% ${fillPercent}%,
                ${emptyColor} ${fillPercent}% 100%
              )`
            }}
          >
            <div
              className="volume-handle"
              style={{
                left: `${value * 100}%`
              }}
            />
          </div>
        </div>
      }
      toolTipText={
        <div className='volume-value'>
          {text}
        </div>
      }
    />
  )
}

export default VolumeSlider
