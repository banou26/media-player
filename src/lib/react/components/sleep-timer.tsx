import type { SleepTimer } from '../hooks/use-sleep-timer'
import type { SleepTimerControl } from '../source-feature'

import { useEffect, useState } from 'react'

import { usePlayer } from '../player'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import { TrackMenu } from './track-menu'

const CHOICES = [15, 30, 45, 60]
const MINUTE = 60_000

/** The minutes a time was chosen as, which it does not say itself. For every player of the page, the next one too. */
const chosen = new Map<SleepTimer | null, number>()

/** What is left of the timer, for as long as it is on screen. */
export const SleepTimerLeft = ({ value }: { value: SleepTimer }) => {
  const { format, number } = useLabels()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [])
  if (value === 'episode') return format(LABELS.endOfEpisode)
  // on one line, also beside a long label on a phone
  return number(Math.max(0, Math.ceil((value - now) / MINUTE)), { style: 'unit', unit: 'minute' }).replace(' ', '\u00a0')
}

export const SleepTimerPage = ({ timer: { value, setValue }, onBack }: { timer: SleepTimerControl, onBack: () => void }) => {
  const { format, number } = useLabels()
  // without it nothing follows the episode anyway
  const autoplayNext = usePlayer((state) => state.autoplayNext)

  const choose = (id: string | number | undefined) => {
    if (typeof id === 'number') {
      const until = Date.now() + id * MINUTE
      chosen.set(until, id)
      setValue(until)
    } else setValue(id === 'episode' ? id : null)
    onBack()
  }

  return (
    <TrackMenu
      title={format(LABELS.sleepTimer)}
      tracks={[
        ...CHOICES.map((minutes) => ({ id: minutes, label: number(minutes, { style: 'unit', unit: 'minute', unitDisplay: 'long' }) })),
        ...autoplayNext ? [{ id: 'episode', label: format(LABELS.endOfEpisode) }] : [],
      ]}
      selected={chosen.get(value) ?? value ?? undefined}
      onSelect={choose}
      onBack={onBack}
      offLabel={format(LABELS.sleepOff)}
    />
  )
}
