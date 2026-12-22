/// <reference types="@emotion/react/types/css-prop" />
import type { SubtitleCue } from '../../engine'

import { useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { css } from '@emotion/react'

import { playheadOf, usePlayer } from '../player'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import { formatTime } from '../../utils/time'
import { MenuPage, MenuRow, showCurrentRow } from './menu'

const ROWS = 6
/** How long the page has to be left alone before it moves, in ms. */
const HOLD_MS = 2_000

const style = css`
  &.popover.cue-sync > div {
    padding-right: 12px;

    > div:first-of-type {
      min-width: 0;
    }
  }

  .line {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`

/** The lines of the selected subtitle track. A file's own arrive with the rest of it, as what is buffered grows. */
export const useSubtitleCues = () => {
  const subtitleCues = usePlayer((state) => state.subtitleCues)
  usePlayer((state) => state.buffered)
  return subtitleCues()
}

/** Words shown again before they are gone, as the layers and frames of styled subtitles are, make one line. */
const toLines = (cues: readonly SubtitleCue[]) => {
  const lines: SubtitleCue[] = []
  const last = new Map<string, SubtitleCue>()
  for (const cue of cues) {
    const text = cue.text.replace(/\s+/g, ' ')
    const shown = last.get(text)
    if (shown && cue.start <= shown.end) shown.end = Math.max(shown.end, cue.end)
    else {
      const line = { ...cue, text }
      last.set(text, line)
      lines.push(line)
    }
  }
  return lines
}

/**
 * The lines around the playhead, one of which the viewer hears: pressing it makes it start now.
 *
 * The rows are picked again only once the playhead is at the first or the last of them, so they change with every other
 * line at most, and never under a finger or a button that is down, nor within two seconds of a pointer, a press or the
 * focus moving on the page.
 */
export const CueSyncMenu = ({ onBack }: { onBack: () => void }) => {
  const player = usePlayer()
  const { format } = useLabels()
  const settings = usePlayer((state) => state.subtitleSettings)
  const time = usePlayer((state) => state.seekingTo ?? state.currentTime)
  const cues = useSubtitleCues()
  const lines = useMemo(() => toLines(cues), [cues])
  const offset = settings?.offset ?? 0

  const distance = ({ start }: SubtitleCue) => Math.abs(start + offset - time)
  const nearestOf = (among: SubtitleCue[]) =>
    among.reduce((best, line, index) => distance(line) < distance(among[best]!) ? index : best, 0)
  const pick = () => [...lines].sort((a, b) => distance(a) - distance(b)).slice(0, ROWS).sort((a, b) => a.start - b.start)
  const [rows, setRows] = useState(pick)
  const nearest = nearestOf(rows)

  const page = useRef<HTMLDivElement>(null)
  const touchedAt = useRef(-Infinity)
  const touch = () => { touchedAt.current = performance.now() }
  const [woken, wake] = useReducer((count: number) => count + 1, 0)
  useLayoutEffect(() => {
    if (page.current?.matches(':active')) touch()
    const wait = touchedAt.current + HOLD_MS - performance.now()
    if (wait > 0) {
      const timer = setTimeout(wake, wait)
      return () => clearTimeout(timer)
    }
    // told by its time, since every line is made anew when more of them become known
    const inside = rows.slice(1, ROWS - 1).some(({ start }) => start === lines[nearestOf(lines)]?.start)
    const next = inside && rows.length === ROWS ? rows : pick()
    if (next.some((line, index) => line !== rows[index])) setRows(next)
    else showCurrentRow(page.current)
  }, [time, offset, lines, rows, woken])

  if (!settings) return null

  const startNow = ({ start }: SubtitleCue) => {
    touch()
    // the timing is kept to 10 ms, so aimed that far into the line it cannot land just ahead of a paused picture
    settings.setOffset(playheadOf(player) - start - 0.01)
  }

  return (
    <MenuPage
      ref={page}
      css={style}
      className='track-list cue-sync'
      title={format(LABELS.cueSync)}
      onBack={onBack}
      onPointerDown={touch}
      onPointerMove={touch}
      // a finger that scrolls the page sends no more pointer events
      onTouchMove={touch}
      onWheel={touch}
      onFocus={touch}
    >
      {rows.map((line, index) => (
        <MenuRow
          // by place, so the focus stays on the page when the rows are picked again
          key={index}
          label={<div className='line' dir='auto'>{line.text}</div>}
          value={formatTime(line.start)}
          current={index === nearest}
          onPress={() => startNow(line)}
        />
      ))}
    </MenuPage>
  )
}
