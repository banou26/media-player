import type { PlayerSettings } from '@banou/media-player'
import type { Place } from './store'

import { useSyncExternalStore } from 'react'

import { createSettings } from './store'

const storage = (() => {
  try { return window.localStorage } catch { return undefined }
})()

/** Two tabs writing at once would each start from a copy without the other's change. */
const together = (work: () => Promise<Place>): Promise<Place> =>
  navigator.locks ? navigator.locks.request('player-settings', work) : work()

export const settings = createSettings(storage, together)
window.addEventListener('storage', settings.refresh)

export const useSettings = (): PlayerSettings => useSyncExternalStore(settings.subscribe, settings.get)
export const useSettingsPlace = () => useSyncExternalStore(settings.subscribe, settings.place)

let account: Promise<typeof import('./account')> | undefined
/** FKN's own code is only fetched for this, and nothing waits for it: a video starts with what this browser remembers. */
export const followAccount = () => account ??= import('./account').catch(cause => {
  account = undefined
  throw cause
})
