/// <reference types="@emotion/react/types/css-prop" />
import { useEffect, useState } from 'react'
import { css } from '@emotion/react'

import { fonts } from '../../utils/fonts'
import { clampSeekStep, DEFAULT_SEEK_STEP } from '../../utils/seek-window'
import { usePlayer } from '../player'
import { usePlayerWindow } from '../player-window'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import { keyOf, RESERVED_KEYS, resolveShortcutKeys, SHORTCUTS } from '../shortcuts'
import { MenuPage } from './menu'

const SEEK_PRESETS = [5, 10, 15, 30] as const
const IGNORED_CAPTURE_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph', 'Dead', 'Unidentified'])

const style = css`
  &.shortcut-list > .shortcut {
    padding-right: 12px;

    > div:first-of-type {
      overflow-wrap: anywhere;
    }

    > .keys {
      flex-shrink: 0;
      display: flex;
      gap: 4px;
    }
  }

  .key {
    appearance: none;
    background: transparent;
    color: inherit;
    padding: 0 7px;
    border: 1px solid rgba(255, 255, 255, 0.4);
    border-radius: 4px;
    cursor: pointer;
    ${fonts.bSmall.regular}

    &:hover {
      background: rgba(255, 255, 255, 0.12);
    }

    &[aria-pressed='true'] {
      background: #fff;
      color: #1c1c1c;
      border-color: #fff;
    }
  }

  &.popover.shortcut-list > div.seek-step-row {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
    padding: 8px 12px;
    cursor: default;

    .seek-step-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      overflow-wrap: anywhere;
    }

    .seek-step-pills {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 4px;
      width: 100%;
    }

    .step-pill {
      appearance: none;
      border: 1px solid rgba(255, 255, 255, 0.22);
      border-radius: 4px;
      background: rgba(255, 255, 255, 0.08);
      color: #fff;
      font: inherit;
      font-size: 11px;
      padding: 4px 2px;
      cursor: pointer;
      justify-content: center;
      overflow-wrap: anywhere;
      @media (pointer: coarse) { min-height: 36px; }

      &:hover { background: rgba(255, 255, 255, 0.18); }
      &[aria-pressed='true'] {
        background: #fff;
        color: #1c1c1c;
        border-color: #fff;
        font-weight: 600;
      }
    }
  }

  &.popover.shortcut-list > div.shortcut-reset {
    display: flex;
    justify-content: center;
    padding: 8px 12px;

    > button {
      appearance: none;
      border: 1px solid rgba(255, 255, 255, 0.25);
      border-radius: 4px;
      background: transparent;
      color: #fff;
      font: inherit;
      font-size: 12px;
      padding: 4px 10px;
      cursor: pointer;
      overflow-wrap: anywhere;

      &:hover {
        background: rgba(255, 255, 255, 0.14);
      }
    }
  }
`

const ARROWS: Readonly<Record<string, string>> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' }

/** The keys that do something on this media now, with click-to-rebind support and seek step presets. */
export const ShortcutList = ({ onBack }: { onBack: () => void }) => {
  const { format } = useLabels()
  const player = usePlayer()
  const view = usePlayerWindow()
  const keybinds = usePlayer((state) => state.keybinds)
  const setKeybind = usePlayer((state) => state.setKeybind)
  const resetKeybinds = usePlayer((state) => state.resetKeybinds)
  const seekStep = clampSeekStep(usePlayer((state) => state.seekStep) ?? DEFAULT_SEEK_STEP)
  const setSeekStep = usePlayer((state) => state.setSeekStep)
  const [capturing, setCapturing] = useState<{ id: string, index: number } | null>(null)
  // asked on every change of the player, since what they can do depends on its media
  const shown = usePlayer(() => SHORTCUTS.filter(({ available }) => available(player)))
  const hasOverrides = Object.keys(keybinds ?? {}).length > 0

  useEffect(() => {
    if (!capturing) return
    const onCapture = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      const pressed = keyOf(event)
      if (pressed === 'Escape') {
        setCapturing(null)
        return
      }
      if (IGNORED_CAPTURE_KEYS.has(pressed) || RESERVED_KEYS.has(pressed)) return
      if ((event.ctrlKey || event.metaKey || event.altKey) && !event.getModifierState('AltGraph')) return
      setKeybind(capturing.id, capturing.index, pressed)
      setCapturing(null)
    }
    view.addEventListener('keydown', onCapture, true)
    return () => view.removeEventListener('keydown', onCapture, true)
  }, [capturing, setKeybind, view])

  const formatKey = (key: string) => key === ' ' ? format(LABELS.spaceKey) : ARROWS[key] ?? key

  return (
    <MenuPage title={format(LABELS.keyboardShortcuts)} className='track-list shortcut-list' css={style} onBack={onBack}>
      {shown.map((shortcut) => shortcut.label && (
        <div key={shortcut.label} className='shortcut no-hover'>
          <div>{format(shortcut.label)}</div>
          <div className='keys'>
            {resolveShortcutKeys(shortcut, keybinds).map((key, index) => {
              const active = capturing?.id === shortcut.id && capturing.index === index
              return (
                <button
                  key={`${shortcut.id}-${index}`}
                  type='button'
                  className='key'
                  aria-pressed={active}
                  aria-label={active ? format(LABELS.pressKey) : undefined}
                  onClick={() => setCapturing(active ? null : { id: shortcut.id, index })}
                >
                  {active ? '...' : formatKey(key)}
                </button>
              )
            })}
          </div>
        </div>
      ))}
      <div className='seek-step-row setting-section no-hover'>
        <div className='seek-step-head'>
          <span>{format(LABELS.seekStep)}</span>
          <span className='secondary'>{`${seekStep}s`}</span>
        </div>
        <div className='seek-step-pills'>
          {SEEK_PRESETS.map((step) => (
            <button
              key={step}
              type='button'
              className='step-pill'
              aria-pressed={seekStep === step}
              onClick={() => setSeekStep(step)}
            >
              {`${step}s`}
            </button>
          ))}
        </div>
      </div>
      {hasOverrides ? (
        <div className='shortcut-reset no-hover'>
          <button type='button' onClick={() => { setCapturing(null); resetKeybinds() }}>
            {format(LABELS.resetShortcuts)}
          </button>
        </div>
      ) : null}
    </MenuPage>
  )
}
