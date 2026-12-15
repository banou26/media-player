import type { ButtonHTMLAttributes, ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

import { useId, useRef } from 'react'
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

/** Use the top layer so menus in scrolling rails and media grids are never clipped. */
export const Menu = ({ label, icon = MoreHorizontal, title, children, className = '' }: {
  label: string, icon?: LucideIcon, title?: ReactNode, children: ReactNode, className?: string
}) => {
  const id = useId()
  const popup = useRef<HTMLDivElement>(null)
  return (
    <>
      <Button icon={icon} label={label} className={className} aria-controls={id}
        onClick={event => {
          const panel = popup.current!
          if (panel.matches(':popover-open')) return panel.hidePopover()
          const rect = event.currentTarget.getBoundingClientRect()
          panel.showPopover()
          const { width, height } = panel.getBoundingClientRect()
          const below = innerHeight - rect.bottom - 8
          const top = below < height && rect.top > below ? rect.top - height - 5 : rect.bottom + 5
          panel.style.top = Math.max(8, Math.min(top, innerHeight - height - 8)) + 'px'
          panel.style.left = Math.max(8, Math.min(rect.right - width, innerWidth - width - 8)) + 'px'
          if (event.detail === 0) panel.querySelector('button')?.focus()
        }}>
        {title}
      </Button>
      <div className="menu" popover="auto" ref={popup} id={id} aria-label={label}
        onClick={event => {
          if ((event.target as HTMLElement).closest('button')) popup.current?.hidePopover()
        }}
        onKeyDown={event => {
          if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return
          const buttons = Array.from(event.currentTarget.querySelectorAll('button:not(:disabled)')) as HTMLButtonElement[]
          const index = buttons.indexOf(event.target as HTMLButtonElement)
          event.preventDefault()
          buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
        }}>
        {children}
      </div>
    </>
  )
}

/** Only IDs from this open library may be dragged into a playlist or queue. */
export const mediaType = 'application/x-fkn-player-items'

export const draggedIds = (transfer: DataTransfer, items: Map<string, unknown>) =>
  transfer.getData(mediaType).split('\n').filter(id => items.has(id))

export const allowMedia = (event: React.DragEvent) => {
  if (event.dataTransfer.types.includes(mediaType)) {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
  }
}
