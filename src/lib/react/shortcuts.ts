import type { Label } from '../labels'
import type { PlayerMedia } from './media'
import type { PlayerStore } from './player'

import { LABELS } from '../labels'
import { clampToWindow, resolveMediaSeekWindow } from '../utils/seek-window'
import { linearToLogVolume, logToLinearVolume } from '../utils/volume-utils'
import { jumpTo, keepVolume, togglePlayerPlayback } from './player'

// what the keys give with Shift on a keyboard with Latin letters
const SIGNS: Record<string, string> = { Comma: '<', Period: '>', Slash: '?' }

/** The key as the shortcuts name it, also with Caps Lock on or on a keyboard without Latin letters. */
export const keyOf = ({ key, code, shiftKey }: Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey'>) => {
  if (key.length > 1) return key
  const byPlace = key > '~'
  if (shiftKey) return byPlace && SIGNS[code] || key
  return (byPlace && code.startsWith('Key') ? code.slice(3) : key).toLowerCase()
}

const VOLUME_STEP = 0.05
const SEEK_STEP = 5

/** What a shortcut acts on. */
type Controls = {
  player: PlayerStore
  toggleFullscreen: () => void
  toggleShortcutList: () => void
}

type Shortcut = {
  /** Its name in the list, which leaves out one without. */
  label?: Exclude<Label, `${string}{${string}`>
  /** Each as `KeyboardEvent.key` has it. */
  keys: readonly string[]
  /** Whether it goes on while the key is held. */
  repeats?: boolean
  /** Whether it would do something now. If not, the list leaves it out and the key is the page's. */
  available: (player: PlayerStore) => boolean
  run: (controls: Controls, key: string) => void
}

const mediaOf = (player: PlayerStore) => player.target?.media as PlayerMedia | undefined

// Stepped in linear space and converted back, and the mute flag is restored afterwards because setVolume clears it for
// any value above zero. Off the media, since the store hears of either on its queued `volumechange`.
export const stepVolume = (player: PlayerStore, direction: 1 | -1) => {
  const media = mediaOf(player)
  if (!media) return
  const wasMuted = media.muted
  keepVolume(player, () => {
    player.setVolume(linearToLogVolume(logToLinearVolume(media.volume ?? 1) + direction * VOLUME_STEP))
    if (wasMuted && !media.muted) player.toggleMuted()
  })
}

// None while a new media or a rebuild has emptied the element: it reads 0, and Chrome 156 lands a seek from there after
// the rebuild has resumed (2026-11-21)
const seekWindow = (player: PlayerStore) => {
  const media = mediaOf(player)
  return media?.readyState ? resolveMediaSeekWindow(media).window : null
}

/** Every key of the player, for the handler in the control bar and for the list in the settings menu. */
export const SHORTCUTS: readonly Shortcut[] = [
  {
    label: LABELS.playOrPause,
    keys: ['k', ' '],
    available: (player) => !!mediaOf(player),
    run: ({ player }) => togglePlayerPlayback(player),
  },
  {
    label: LABELS.mute,
    keys: ['m'],
    available: (player) => player.volumeAvailability !== 'unavailable',
    run: ({ player }) => keepVolume(player, player.toggleMuted),
  },
  {
    label: LABELS.fullScreen,
    keys: ['f'],
    available: (player) => !player.inPictureInPictureWindow,
    run: ({ toggleFullscreen }) => toggleFullscreen(),
  },
  {
    label: LABELS.skip,
    keys: ['ArrowLeft', 'ArrowRight'],
    repeats: true,
    available: (player) => !!seekWindow(player),
    run: ({ player }, key) => {
      // Where the playhead is going. A seek waiting for its data is only in `seekingTo`, and the store hears of a seek
      // set in this task on the element's queued `seeking`, while the element already reads its target (Chrome 156
      // and Firefox 153, 2026-11-21). Off `state`: the store has a getter only for the fields it was created with.
      const from = player.state.seekingTo ?? mediaOf(player)!.currentTime
      jumpTo(player, clampToWindow(seekWindow(player)!, from + (key === 'ArrowRight' ? SEEK_STEP : -SEEK_STEP)))
    },
  },
  {
    label: LABELS.volume,
    keys: ['ArrowUp', 'ArrowDown'],
    repeats: true,
    available: (player) => player.volumeAvailability === 'available',
    run: ({ player }, key) => stepVolume(player, key === 'ArrowUp' ? 1 : -1),
  },
  {
    label: LABELS.oneFrame,
    keys: ['<', '>'],
    repeats: true,
    available: (player) => !!player.state.stepFrame && !!mediaOf(player)?.readyState,
    run: ({ player }, key) => player.state.stepFrame!(key === '>' ? 1 : -1),
  },
  {
    label: LABELS.saveScreenshot,
    keys: ['x', 'X'],
    available: (player) => !!player.state.snapshot && !!mediaOf(player)?.readyState,
    run: ({ player }, key) => {
      const snapshot = player.state.snapshot!
      const includeSubtitles = key === 'x' && snapshot.hasSubtitles
      void snapshot.capture(includeSubtitles).catch(() => {})
    },
  },
  {
    keys: ['?'],
    available: () => true,
    run: ({ toggleShortcutList }) => toggleShortcutList(),
  },
]
