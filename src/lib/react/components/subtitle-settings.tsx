/// <reference types="@emotion/react/types/css-prop" />
import { useEffect, useState } from 'react'
import { css } from '@emotion/react'

import { SUBTITLE_FONT_NAMES, SUBTITLE_FONT_PRESETS } from '../../engine/subtitle-format'
import { clampSubtitleOffset, SUBTITLE_RENDER_HEIGHTS } from '../../utils/external-subtitles'
import { usePlayer } from '../player'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import { useSubtitleCues } from './cue-sync'
import { MenuPage, MenuRow, MenuSwitch } from './menu'

const OPACITY_PRESETS = [0, 0.25, 0.5, 0.75, 1] as const

const style = css`
  /* Named in full, or the bar's rules for its buttons and the menus' rules for their rows win over these. */
  &.popover.subtitle-settings {
    > div.setting-section {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: 6px;
      padding: 8px 12px;
      cursor: default;
    }

    /* the narrow menu of a phone breaks a long word, or it pushes the controls beside it out */
    > div > span:first-of-type {
      overflow-wrap: anywhere;
    }

    .setting-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      width: 100%;

      > span {
        overflow-wrap: anywhere;
      }
    }

    .setting-value {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: #eee;
      font-size: 12px;
    }

    .offset-input {
      width: 100%;
      box-sizing: border-box;
      border: 1px solid rgba(255, 255, 255, 0.22);
      border-radius: 4px;
      background: rgba(255, 255, 255, 0.08);
      color: #fff;
      font: inherit;
      /* 16px prevents iOS Safari from zooming on input focus. */
      font-size: 16px;
      padding: 4px 8px;
    }

    .step-row {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 4px;
      width: 100%;
    }

    .preset-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 4px;
      width: 100%;
    }

    .scale-row {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin: 0 6px 0 8px;
    }

    .bg-row {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 4px;
      width: 100%;
    }

    .sub-pill {
      appearance: none;
      border: 1px solid rgba(255, 255, 255, 0.22);
      border-radius: 4px;
      background: rgba(255, 255, 255, 0.08);
      color: #fff;
      font: inherit;
      font-size: 11px;
      line-height: 1.2;
      overflow-wrap: anywhere;
      padding: 4px 2px;
      cursor: pointer;
      justify-content: center;
      min-width: 26px;
      @media (pointer: coarse) { min-height: 36px; }

      &:hover:not(:disabled) {
        background: rgba(255, 255, 255, 0.18);
      }

      &[aria-pressed='true'] {
        background: #fff;
        color: #1c1c1c;
        border-color: #fff;
        font-weight: 600;
      }

      &:disabled {
        opacity: 0.4;
        cursor: default;
      }
    }

    .sub-reset-btn {
      appearance: none;
      border: 1px solid rgba(255, 255, 255, 0.22);
      border-radius: 4px;
      background: transparent;
      color: #eee;
      font: inherit;
      font-size: 11px;
      white-space: nowrap;
      padding: 2px 6px;
      cursor: pointer;

      &:hover {
        background: rgba(255, 255, 255, 0.14);
        color: #fff;
      }
    }
  }
`

const formatOffset = (offset: number) => {
  const tenths = Math.round(offset * 10) / 10
  return `${tenths > 0 ? '+' : ''}${tenths.toFixed(1)}s`
}

export const SubtitleSettingsMenu = ({ onBack, onCueSync }: { onBack: () => void, onCueSync: () => void }) => {
  const { format } = useLabels()
  const subtitleSettings = usePlayer((state) => state.subtitleSettings)
  const cues = useSubtitleCues()
  const offset = subtitleSettings?.offset ?? 0
  const [draftOffset, setDraftOffset] = useState(String(offset))
  const [editingOffset, setEditingOffset] = useState(false)

  useEffect(() => {
    if (!editingOffset) setDraftOffset(String(offset))
  }, [offset, editingOffset])

  if (!subtitleSettings) return null

  const {
    setOffset,
    simpleMode,
    simpleModeAvailable,
    setSimpleMode,
    renderHeight,
    setRenderHeight,
    fontPreset,
    setFontPreset,
    fontScale,
    setFontScale,
    backgroundOpacity,
    setBackgroundOpacity,
    position,
    resetPosition,
  } = subtitleSettings

  const commitOffset = (raw: string) => {
    const parsed = Number(raw)
    if (raw.trim() !== '' && Number.isFinite(parsed)) {
      const clamped = clampSubtitleOffset(parsed)
      setOffset(clamped)
      setDraftOffset(String(clamped))
    } else {
      setDraftOffset(String(offset))
    }
  }

  const showOverlayControls = simpleMode || !simpleModeAvailable
  const showRenderHeight = simpleModeAvailable && !simpleMode

  return (
    <MenuPage title={format(LABELS.subtitleSettings)} className='subtitle-settings' css={style} onBack={onBack}>
      <div className='setting-section no-hover'>
        <div className='setting-head'>
          <span>{format(LABELS.subtitleOffset)}</span>
          <span className='setting-value'>
            <span className='offset-readout'>{formatOffset(offset)}</span>
            {offset !== 0 ? (
              <button
                type='button'
                className='sub-reset-btn'
                onClick={() => setOffset(0)}
              >
                {format(LABELS.subtitleReset)}
              </button>
            ) : null}
          </span>
        </div>
        <input
          type='number'
          className='offset-input'
          step='0.1'
          min='-300'
          max='300'
          aria-label={format(LABELS.subtitleOffset)}
          value={draftOffset}
          onFocus={() => setEditingOffset(true)}
          onChange={(event) => {
            const next = event.target.value
            setDraftOffset(next)
            const parsed = Number(next)
            if (next.trim() !== '' && Number.isFinite(parsed)) setOffset(clampSubtitleOffset(parsed))
          }}
          onBlur={() => {
            setEditingOffset(false)
            commitOffset(draftOffset)
          }}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.key === 'Enter') {
              commitOffset(draftOffset)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.currentTarget.blur()
            }
          }}
        />
        <div className='step-row'>
          {([-0.5, -0.1, 0.1, 0.5] as const).map((delta) => (
            <button
              key={delta}
              type='button'
              className='sub-pill'
              onClick={() => setOffset(offset + delta)}
            >
              {delta > 0 ? `+${delta}s` : `${delta}s`}
            </button>
          ))}
        </div>
      </div>
      {cues.length ? <MenuRow label={format(LABELS.cueSync)} opens onPress={onCueSync} /> : null}
      {simpleModeAvailable ? (
        <MenuSwitch label={format(LABELS.subtitleSimpleMode)} on={simpleMode} onChange={setSimpleMode} />
      ) : null}
      {showRenderHeight ? (
        <div className='setting-section no-hover'>
          <div className='setting-head'>
            <span>{format(LABELS.subtitleRenderResolution)}</span>
          </div>
          <div className='step-row'>
            {SUBTITLE_RENDER_HEIGHTS.map((height) => (
              <button
                key={height}
                type='button'
                className='sub-pill'
                aria-pressed={renderHeight === height}
                onClick={() => setRenderHeight(height)}
              >
                {height === 0 ? format(LABELS.subtitleRenderAuto) : `${height}p`}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div className='setting-section no-hover'>
        <div className='setting-head'>
          <span>{format(LABELS.subtitleDialogueFont)}</span>
        </div>
        <div className='preset-grid'>
          {SUBTITLE_FONT_PRESETS.map((preset) => (
            <button
              key={preset}
              type='button'
              className='sub-pill'
              aria-pressed={fontPreset === preset}
              onClick={() => setFontPreset(preset)}
            >
              {preset === 'none' ? format(LABELS.subtitleFontOriginal) : SUBTITLE_FONT_NAMES[preset]}
            </button>
          ))}
        </div>
      </div>
      {showOverlayControls ? (
        <>
          <div className='no-hover'>
            <span>{format(LABELS.subtitleTextSize)}</span>
            <span className='scale-row'>
              <button
                type='button'
                className='sub-pill'
                aria-label={`${format(LABELS.subtitleTextSize)} -`}
                disabled={fontScale <= 0.5}
                onClick={() => setFontScale(fontScale - 0.1)}
              >
                -
              </button>
              <span className='setting-value'>{`${Math.round(fontScale * 100)}%`}</span>
              <button
                type='button'
                className='sub-pill'
                aria-label={`${format(LABELS.subtitleTextSize)} +`}
                disabled={fontScale >= 2}
                onClick={() => setFontScale(fontScale + 0.1)}
              >
                +
              </button>
            </span>
          </div>
          <div className='setting-section no-hover'>
            <div className='setting-head'>
              <span>{format(LABELS.subtitleBackground)}</span>
              <span className='setting-value'>{`${Math.round(backgroundOpacity * 100)}%`}</span>
            </div>
            <div className='bg-row'>
              {OPACITY_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type='button'
                  className='sub-pill'
                  aria-pressed={Math.abs(backgroundOpacity - preset) < 0.01}
                  onClick={() => setBackgroundOpacity(preset)}
                >
                  {`${Math.round(preset * 100)}%`}
                </button>
              ))}
            </div>
          </div>
          {position ? <MenuRow label={format(LABELS.subtitleResetPosition)} onPress={resetPosition} /> : null}
        </>
      ) : null}
    </MenuPage>
  )
}

export default SubtitleSettingsMenu
