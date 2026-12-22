/// <reference types="@emotion/react/types/css-prop" />
import type { Ref } from 'react'

import { useMemo } from 'react'
import { css } from '@emotion/react'
import { Volume1, Volume2, VolumeX } from 'lucide-react'

import { keepVolume, usePlayer } from '../player'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import { TooltipDisplay } from './tooltip-display'
import { fonts } from '../../utils/fonts'
import VolumeSlider from './volume-slider'
import { isSilent, linearToLogVolume, logToLinearVolume } from '../../utils/volume-utils'

const style = css`
  position: relative;
  display: flex;
  align-items: center;

  .volume-slider-container {
    display: flex;
    align-items: center;

    width: 0;
    margin-right: 0;
    overflow: hidden;
    pointer-events: none;

    transition: margin .2s cubic-bezier(0.4,0,1,1), width .2s cubic-bezier(0.4,0,1,1);
    -webkit-transition: margin .2s cubic-bezier(0.4,0,1,1), width .2s cubic-bezier(0.4,0,1,1);

    .volume-slider-background {
      display: flex;
      flex-direction: row;
      align-items: center;

      border-radius: 4px;

      .volume-value {
        ${fonts.bMedium.regular};
        color: #ffffff;
      }
    }
  }

  &:hover .volume-slider-container,
  .volume-slider-container:has(:focus-visible) {
    width: calc(9 * var(--mp-unit));

    transition: margin .2s cubic-bezier(0,0,0.2,1), width .2s cubic-bezier(0,0,0.2,1);
    -webkit-transition: margin .2s cubic-bezier(0,0,0.2,1), width .2s cubic-bezier(0,0,0.2,1);

    pointer-events: auto;
  }

  /* a touch screen has no hover, so the slider stays open there and the button only mutes */
  @media (pointer: coarse) {
    /* auto, not a fixed rem: the container keeps overflow: hidden, so a narrower fixed width
       silently clips the track and makes the clipped part unhittable */
    .volume-slider-container,
    &:hover .volume-slider-container {
      width: auto;

      pointer-events: auto;
    }

    /* a 44px press target around an 18px icon, floored here because the control bar sets the
       padding at a higher specificity */
    .sound {
      /* border-box explicitly, since a consumer reset cannot be assumed */
      box-sizing: border-box;
      justify-content: center;

      min-width: 44px;
      min-height: 44px;
    }
  }

`

export type SoundProps = {
  /** Lands on the button, which is what the control bar attaches its wheel listener to. */
  ref?: Ref<HTMLButtonElement> | ((element: HTMLButtonElement | null) => void)
}

export const Sound = ({ ref }: SoundProps) => {
  const player = usePlayer()
  const { format } = useLabels()
  const volume = usePlayer((state) => state.volume)
  const muted = usePlayer((state) => state.muted)
  const volumeAvailability = usePlayer((state) => state.volumeAvailability)
  const silent = muted || isSilent(volume)

  // the store holds gain, the slider holds linear position, so every read and write converts
  const linearVolume = useMemo(() => logToLinearVolume(volume), [volume])

  const setVolume = (newLinearVolume: number) => keepVolume(player, () => player.setVolume(linearToLogVolume(newLinearVolume)))

  return (
    <div css={style}>
      <TooltipDisplay
        id='sound'
        text={
          <button
            className='sound'
            type='button'
            onClick={() => keepVolume(player, player.toggleMuted)}
            ref={ref}
            // A static name with the state on `aria-pressed`. Renaming a control when it is activated
            // announces the state twice and breaks the expectation that a control keeps its name.
            aria-label={format(LABELS.mute)}
            aria-pressed={silent}
          >
            {silent
              ? <VolumeX size={18} color='#fff' />
              : volume <= 0.5
                ? <Volume1 size={18} color='#fff' />
                : <Volume2 size={18} color='#fff' />
            }
          </button>
        }
        toolTipText={
          <span>{format(silent ? LABELS.unmuteKey : LABELS.muteKey)}</span>
        }
      />
      {/* an iPhone's volume belongs to its buttons, and a page cannot set it */}
      {volumeAvailability === 'unsupported' ? null : (
        <div className='volume-slider-container'>
          <div className='volume-slider-background'>
            <VolumeSlider
              value={muted ? 0 : linearVolume}
              onChange={setVolume}
            />
          </div>
        </div>
      )}
    </div>
  )
}

export default Sound
