/// <reference types="@emotion/react/types/css-prop" />
import type { KeyboardEvent } from 'react'
import type { Bookmark } from '../source-feature'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { css } from '@emotion/react'
import { BookmarkIcon, BookmarkPlus, Pencil, Trash2 } from 'lucide-react'

import { playheadOf, usePlayer } from '../player'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import { formatTime } from '../../utils/time'
import { MenuPage, MenuRow, pressable, showCurrentRow } from './menu'

const style = css`
  /* Named in full, or the bar's rules for its buttons and their icons win over these. */
  &.popover.chapters {
    > div {
      padding-right: 12px;
      overflow-wrap: anywhere;
    }

    > .moment {
      padding: 0;
      gap: 0;
      align-items: stretch;
    }

    .moment svg {
      width: 14px;
      height: 14px;
      flex-shrink: 0;
    }

    .jump {
      flex: 1;
      min-width: 0;
      justify-content: flex-start;
      gap: 8px;
      padding: 8px 6px 8px 12px;
      &:last-child {
        padding-right: 12px;
      }
    }

    .name {
      flex: 1;
      min-width: 0;
    }

    .moment button {
      width: 32px;
      flex-shrink: 0;
      justify-content: center;
      cursor: pointer;
      @media (pointer: coarse) {
        width: 44px;
      }
    }

    .jump:not(.unavailable):hover,
    .moment button:hover {
      background-color: rgba(255, 255, 255, .1);
    }

    .jump:focus-visible,
    .moment button:focus-visible,
    input:focus-visible {
      outline: 2px solid #fff;
      outline-offset: -3px;
    }

    > .renaming {
      align-items: center;
      gap: 8px;
      padding: 0 8px 0 12px;
    }

    input {
      flex: 1;
      min-width: 0;
      height: 28px;
      margin: 4px 0;
      padding: 0 6px;
      border: 1px solid #555;
      border-radius: 4px;
      background-color: #363636;
      color: inherit;
      font: inherit;
      @media (pointer: coarse) {
        height: 36px;
        /* iOS zooms the page in on a field with smaller text */
        font-size: 16px;
      }
    }
  }
`

/**
 * How soon after a removal a press is the second half of a double one, in ms, and not meant for the row that has moved
 * there. By time, since WebKit counts each tap as the first.
 */
const DOUBLE_PRESS_MS = 500

const startTyping = (field: HTMLInputElement | null) => {
  field?.focus()
  field?.select()
}

/** A saved moment, whose name is edited in its place: leaving the field saves it, and Escape puts the old name back. */
const MomentRow = ({ moment: { time, title = '' }, onJump, onRename, onRemove }: {
  moment: Bookmark
  /** Absent for a moment past the end of the file. */
  onJump?: () => void
  /** Absent, as `onRemove` is, when the host keeps no moments. */
  onRename?: (title: string) => void
  onRemove?: () => void
}) => {
  const { format } = useLabels()
  const [renaming, setRenaming] = useState(false)
  const renameButton = useRef<HTMLButtonElement>(null)
  // whether a key ended the edit, which then gives the focus back to the button that began it
  const byKey = useRef(false)
  useEffect(() => {
    if (!renaming && byKey.current) renameButton.current?.focus()
    byKey.current = false
  }, [renaming])

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // 229 is a key an input method took, which Safari does not call composing
    if ((event.key !== 'Enter' && event.key !== 'Escape') || event.keyCode === 229) return
    event.stopPropagation()
    // or the same Enter goes on to press that button
    event.preventDefault()
    byKey.current = true
    if (event.key === 'Escape') event.currentTarget.value = title
    event.currentTarget.blur()
  }

  if (renaming) {
    return (
      <div className='moment renaming no-hover'>
        <BookmarkIcon />
        <input
          ref={startTyping}
          type='text'
          dir='auto'
          aria-label={format(LABELS.rename)}
          placeholder={format(LABELS.savedMoment)}
          defaultValue={title}
          onKeyDown={onKeyDown}
          onBlur={(event) => {
            const name = event.currentTarget.value.trim()
            if (name !== title) onRename!(name)
            setRenaming(false)
          }}
        />
      </div>
    )
  }

  return (
    <div className='moment no-hover'>
      <div role='button' aria-disabled={!onJump} className={onJump ? 'jump' : 'jump unavailable'} {...pressable(onJump)}>
        <BookmarkIcon />
        <span className='name' dir='auto'>{title || format(LABELS.savedMoment)}</span>
        <span className='secondary'>{formatTime(time)}</span>
      </div>
      {onRename
        ? <button ref={renameButton} type='button' aria-label={format(LABELS.rename)} onClick={() => setRenaming(true)}><Pencil /></button>
        : null}
      {onRemove
        ? <button type='button' aria-label={format(LABELS.remove)} onClick={onRemove}><Trash2 /></button>
        : null}
    </div>
  )
}

/** The chapters and the moments the viewer saved, by time. Pressing one goes there and leaves the page open. */
export const ChaptersMenu = ({ onBack }: { onBack: () => void }) => {
  const player = usePlayer()
  const { format } = useLabels()
  const chapters = usePlayer((state) => state.chapters)
  const bookmarks = usePlayer((state) => state.bookmarks)
  const duration = usePlayer((state) => state.duration)
  const requestSeek = usePlayer((state) => state.requestSeek)
  // a media cuts the time it is sent to short, by less than this, and would be back in the chapter before
  const time = usePlayer((state) => state.seekingTo ?? state.currentTime) + 0.001
  const { moments = [], change } = bookmarks ?? {}

  const page = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => showCurrentRow(page.current), [])

  // each change builds on the one before, which an app in another page may not have answered yet
  const latest = useRef(moments)
  useLayoutEffect(() => { latest.current = moments }, [bookmarks])
  const report = (next: Bookmark[]) => {
    latest.current = next
    change!(next)
  }

  const removedAt = useRef(-Infinity)
  const jump = (to: number) => requestSeek ? requestSeek(to) : void player.seek(to)
  const save = () => {
    const now = playheadOf(player)
    if (latest.current.some((moment) => Math.floor(moment.time) === Math.floor(now))) return
    report([...latest.current, { time: now }])
  }

  const rows = [
    ...chapters.map(({ start, end, title }, index) => ({
      at: start,
      row: (
        <MenuRow
          key={`chapter ${index}`}
          label={<span dir='auto'>{title.trim() || format(LABELS.chapter, { number: index + 1 })}</span>}
          value={formatTime(start)}
          current={start <= time && time < end}
          onPress={() => jump(start)}
        />
      ),
    })),
    ...moments.map((moment, index) => ({
      at: moment.time,
      row: (
        <MomentRow
          key={`moment ${moment.time} ${index}`}
          moment={moment}
          onJump={moment.time <= duration ? () => jump(moment.time) : undefined}
          onRename={change && ((title) => {
            report(latest.current.map((other) => other === moment ? { ...other, title: title || undefined } : other))
          })}
          onRemove={change && (() => {
            removedAt.current = performance.now()
            report(latest.current.filter((other) => other !== moment))
            // the button goes with its row, and the focus would with it
            page.current?.querySelector<HTMLElement>('.track-footer-action')?.focus()
          })}
        />
      ),
    })),
  ].sort((a, b) => a.at - b.at)

  return (
    <MenuPage
      ref={page}
      css={style}
      className='track-list chapters'
      title={format(LABELS.chapters)}
      onBack={onBack}
      onClickCapture={(event) => { if (performance.now() - removedAt.current < DOUBLE_PRESS_MS) event.stopPropagation() }}
    >
      {rows.map(({ row }) => row)}
      {change
        ? (
          <div role='button' className='track-footer-action' {...pressable(save)}>
            <BookmarkPlus />
            <span className='track-label'>{format(LABELS.saveMoment)}</span>
          </div>
        )
        : null}
    </MenuPage>
  )
}
