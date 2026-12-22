import type { HTMLAttributes, KeyboardEvent, ReactNode, Ref } from 'react'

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

/** Pressing Reset takes its row away, and a keyboard's focus with it, so that goes to the title of the page instead. */
const keepFocus = (row: HTMLElement | null) => () => {
  if (row?.matches(':focus-visible')) row.closest('.popover')?.querySelector<HTMLElement>('.back')?.focus()
}

/** A row that does one thing, or opens a page of its own with `opens`. */
export const MenuRow = ({ label, value, opens, current, className, onPress }: {
  label: ReactNode
  /** What the page behind it is set to now, or what else there is to say about the row. */
  value?: ReactNode
  opens?: boolean
  /** Marks the row the playhead is at. */
  current?: boolean
  className?: string
  onPress: () => void
}) => (
  <div role='button' ref={keepFocus} className={className} aria-current={current || undefined} {...pressable(onPress)}>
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
export const MenuPage = ({ title, className, onBack, children, ...props }: {
  title: ReactNode
  onBack: () => void
  ref?: Ref<HTMLDivElement>
} & Omit<HTMLAttributes<HTMLDivElement>, 'title'>) => (
  <div tabIndex={-1} {...props} className={className ? `popover ${className}` : 'popover'}>
    <div className='back' role='button' {...pressable(onBack)}>
      <ChevronLeft />
      <span>{title}</span>
    </div>
    {children}
  </div>
)

/** Scrolls a page to its current row. By hand, since `scrollIntoView` would scroll the host's page as well. */
export const showCurrentRow = (page: HTMLElement | null) => {
  const row = page?.querySelector<HTMLElement>('[aria-current]')
  if (page && row) page.scrollTop = row.offsetTop - (page.clientHeight - row.offsetHeight) / 2
}
