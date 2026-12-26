import type { ButtonHTMLAttributes, ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

import { useEffect, useId, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { MoreHorizontal } from 'lucide-react'

/** Icon-only actions keep an accessible name and a pointer tooltip. */
export const Button = ({ icon: Icon, children, label, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: LucideIcon, label?: string
}) => (
  <button type="button" className={'action ' + (!children ? 'icon-only ' : '') + className}
    title={label} aria-label={label} {...props}>
    {Icon && <Icon size={18} aria-hidden="true" />}
    {children}
  </button>
)

/** Not before Safari 17, Chrome 114 and Firefox 125. A menu lies in the page there, and the next press beside it closes it. */
const hasPopover = 'popover' in HTMLElement.prototype

/** Use the top layer so menus in scrolling rails and media grids are never clipped. */
export const Menu = ({ label, icon = MoreHorizontal, title, children, className = '' }: {
  label: string, icon?: LucideIcon, title?: ReactNode, children: ReactNode, className?: string
}) => {
  const id = useId()
  const popup = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const hide = () => {
    if (hasPopover) popup.current?.hidePopover()
    else setOpen(false)
  }
  useEffect(() => {
    if (!open || hasPopover) return
    const press = ({ target }: Event) => { if (!popup.current!.contains(target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', press)
    return () => document.removeEventListener('pointerdown', press)
  }, [open])
  return (
    <>
      <Button icon={icon} label={label} className={className} aria-controls={id} aria-expanded={open}
        onClick={event => {
          const panel = popup.current!
          if (hasPopover ? panel.matches(':popover-open') : open) return hide()
          const rect = event.currentTarget.getBoundingClientRect()
          // its size decides on its place
          flushSync(() => setOpen(true))
          if (hasPopover) panel.showPopover()
          panel.style.top = panel.style.left = '0'
          // outside of the top layer it is placed in the list around it
          const { width, height, x, y } = panel.getBoundingClientRect()
          const below = innerHeight - rect.bottom - 8
          const top = below < height && rect.top > below ? rect.top - height - 5 : rect.bottom + 5
          panel.style.top = Math.max(8, Math.min(top, innerHeight - height - 8)) - y + 'px'
          panel.style.left = Math.max(8, Math.min(rect.right - width, innerWidth - width - 8)) - x + 'px'
          if (event.detail === 0) panel.querySelector('button')?.focus()
        }}>
        {title}
      </Button>
      <div className="menu" popover={hasPopover ? 'auto' : undefined} hidden={!open} ref={popup} id={id} role="group" aria-label={label}
        onToggle={event => setOpen(event.newState === 'open')}
        onBlur={({ currentTarget, relatedTarget }) => {
          // Tab went on behind it. The button that opened it closes it by itself.
          if (relatedTarget && !currentTarget.contains(relatedTarget) && relatedTarget.getAttribute('aria-controls') !== id) hide()
        }}
        onClick={event => {
          if ((event.target as HTMLElement).closest('button')) hide()
        }}
        onKeyDown={event => {
          if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return
          const buttons = Array.from(event.currentTarget.querySelectorAll('button:not(:disabled)')) as HTMLButtonElement[]
          const index = buttons.indexOf(event.target as HTMLButtonElement)
          event.preventDefault()
          buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
        }}>
        {open && children}
      </div>
    </>
  )
}

/** Only IDs from this open library may be dragged into a playlist or queue. */
const mediaType = 'application/x-fkn-player-items'
/** The IDs of a drag that began here: Chrome on Android names a type of a page's own only once it is over (149, 2026-12-23). */
let dragged: string[] = []

/** For an element that can be dragged there. */
export const dragMedia = (ids: string[], effect: 'move' | 'copyMove') => ({
  draggable: true,
  onDragStart: ({ dataTransfer, currentTarget }: React.DragEvent) => {
    dataTransfer.setData(mediaType, ids.join('\n'))
    dataTransfer.effectAllowed = effect
    dragged = ids
    // an entry of the queue can have scrolled out of the page by then, and the window hears nothing of its end
    currentTarget.addEventListener('dragend', () => { dragged = [] }, { once: true })
  },
})

/** For an element that `take`s what is dropped on it. */
export const dropMedia = (items: Map<string, unknown>, take: (ids: string[]) => void) => {
  const allow = (event: React.DragEvent) => {
    if (!dragged.length && !event.dataTransfer.types.includes(mediaType)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
  }
  return {
    // a finger that stops as it reaches the element sends no dragover (the same Chrome)
    onDragEnter: allow,
    onDragOver: allow,
    onDrop: (event: React.DragEvent) => {
      const data = event.dataTransfer.getData(mediaType)
      const ids = (data ? data.split('\n') : dragged).filter(id => items.has(id))
      if (!ids.length) return
      event.stopPropagation()
      take(ids)
    },
  }
}

const stops = '.media-link, .collections > button'
export const focusFirst = () => document.querySelector('.browser')?.querySelector<HTMLElement>(stops)?.focus()

/** Arrow keys move between items the way they are laid out, in rows and columns. */
export const moveFocus = (event: React.KeyboardEvent<HTMLElement>) => {
  const { key, target } = event
  if (!key.startsWith('Arrow') || event.altKey || event.ctrlKey || event.metaKey) return
  if (!(target instanceof HTMLElement) || !target.matches(stops)) return
  event.preventDefault()
  const links = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(stops))
  if (key === 'ArrowLeft' || key === 'ArrowRight') return links[links.indexOf(target) + (key === 'ArrowLeft' ? -1 : 1)]?.focus()
  const here = target.getBoundingClientRect()
  const distance = (link: HTMLElement) => {
    const { top, left } = link.getBoundingClientRect()
    const rows = key === 'ArrowDown' ? top - here.top : here.top - top
    return rows > 1 ? rows * 10_000 + Math.abs(left - here.left) : Infinity
  }
  links.reduce((best, link) => distance(link) < distance(best) ? link : best, target).focus()
}
