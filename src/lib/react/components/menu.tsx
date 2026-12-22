import type { KeyboardEvent, ReactNode } from 'react'

import { ChevronLeft, ChevronRight } from 'lucide-react'

import { useLabels } from '../labels'
import { LABELS } from '../../labels'

/**
 * What makes a row work from the keyboard as from a pointer. The key stops at the row: the player's shortcuts listen on
 * the window, where Space would play or pause as well.
 */
export const pressable = (press: (() => void) | undefined) => press ? {
  tabIndex: 0,
  onClick: press,
  onKeyDown: (event: KeyboardEvent) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) press()
  },
} : {}

/** A row that does one thing, or opens a page of its own with `opens`. */
export const MenuRow = ({ label, value, opens, onPress }: {
  label: ReactNode
  /** What the page behind it is set to now. */
  value?: ReactNode
  opens?: boolean
  onPress: () => void
}) => (
  <div role='button' {...pressable(onPress)}>
    <div>{label}</div>
    <div>
      {value ? <span className='secondary'>{value}</span> : null}
      {opens ? <ChevronRight /> : null}
    </div>
  </div>
)

/** An on and off row. Without `available` it stays listed, says so, and cannot be pressed. */
export const MenuSwitch = ({ label, on, available = true, onChange }: {
  label: ReactNode
  on: boolean
  available?: boolean
  onChange: (on: boolean) => void
}) => {
  const { format } = useLabels()
  return (
    <div
      role='switch'
      aria-checked={available && on}
      aria-disabled={!available}
      className={available ? undefined : 'no-hover unavailable'}
      {...pressable(available ? () => onChange(!on) : undefined)}
    >
      <div>{label}</div>
      <div>
        {available
          ? <span className={on ? 'switch on' : 'switch'} />
          : <span className='secondary'>{format(LABELS.unavailable)}</span>}
      </div>
    </div>
  )
}

/** A page opened from a row: its title, which leads back, over its rows. */
export const MenuPage = ({ title, className, onBack, children }: {
  title: ReactNode
  className?: string
  onBack: () => void
  children?: ReactNode
}) => (
  <div className={className ? `popover ${className}` : 'popover'}>
    <div className='back' role='button' {...pressable(onBack)}>
      <ChevronLeft />
      <span>{title}</span>
    </div>
    {children}
  </div>
)
