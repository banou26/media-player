import { createContext } from 'react'

/** Layer inside Chrome that holds tooltip chips so overflow:hidden ancestors cannot clip them and Doc PiP carries them along. */
export const TooltipLayerContext = createContext<HTMLElement | null>(null)
