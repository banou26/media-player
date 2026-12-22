/// <reference types="@emotion/react/types/css-prop" />
import { css } from '@emotion/react'

import { fonts } from '../../utils/fonts'
import { usePlayer } from '../player'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import { SHORTCUTS } from '../shortcuts'
import { MenuPage } from './menu'

const style = css`
  &.shortcut-list > .shortcut {
    padding-right: 12px;

    > .keys {
      flex-shrink: 0;
      gap: 4px;
    }
  }

  .key {
    padding: 0 7px;
    border: 1px solid rgba(255, 255, 255, 0.4);
    border-radius: 4px;
    ${fonts.bSmall.regular}
  }
`

const ARROWS: Readonly<Record<string, string>> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' }

/** The keys that do something on this media now. */
export const ShortcutList = ({ onBack }: { onBack: () => void }) => {
  const { format } = useLabels()
  const player = usePlayer()
  // asked on every change of the player, since what they can do depends on its media
  const shown = usePlayer(() => SHORTCUTS.filter(({ available }) => available(player)))

  return (
    <MenuPage title={format(LABELS.keyboardShortcuts)} className='track-list shortcut-list' css={style} onBack={onBack}>
      {shown.map(({ label, keys }) => label && (
        <div key={label} className='shortcut no-hover'>
          <div>{format(label)}</div>
          <div className='keys'>
            {keys.map((key) => <span key={key} className='key'>{key === ' ' ? format(LABELS.spaceKey) : ARROWS[key] ?? key}</span>)}
          </div>
        </div>
      ))}
    </MenuPage>
  )
}
