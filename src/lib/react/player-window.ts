import { createContext, useContext } from 'react'

export const PlayerWindowContext = createContext<Window | null>(null)

/**
 * The window whose document holds the player: the page's, or a Document Picture-in-Picture window's while the player
 * is in one.
 *
 * The code keeps running in the page's realm wherever the player is, so the global `window` and `document` stay the
 * page's. Listeners that must hear the viewer, frame callbacks and observers that must run while the page is hidden,
 * and hit tests go through this instead, and an effect that uses it lists it as a dependency so it moves with the
 * player.
 */
export const usePlayerWindow = () => (useContext(PlayerWindowContext) ?? window) as Window & typeof globalThis
