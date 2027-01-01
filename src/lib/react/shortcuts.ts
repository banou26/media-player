import type { Label } from '../labels'
import type { PlayerMedia } from './media'
import type { PlayerStore } from './player'

import { LABELS } from '../labels'
import { clampSeekStep, clampToWindow, DEFAULT_SEEK_STEP, resolveMediaSeekWindow } from '../utils/seek-window'
import { linearToLogVolume, logToLinearVolume } from '../utils/volume-utils'
import { jumpTo, keepVolume, togglePlayerPlayback } from './player'

// what the keys give with Shift on a keyboard with Latin letters
const SIGNS: Record<string, string> = { Comma: '<', Period: '>', Slash: '?' }

/** Keys that cannot be reassigned as custom shortcuts. */
export const RESERVED_KEYS: ReadonlySet<string> = new Set(['Escape', 'Tab', '?'])

export type ShortcutId =
  | 'playOrPause'
  | 'mute'
  | 'fullScreen'
  | 'skip'
  | 'volume'
  | 'oneFrame'
  | 'cycleSubtitles'
  | 'fillScreen'
  | 'saveScreenshot'
  | 'statsOverlay'
  | 'shortcutList'

/** The key as the shortcuts name it, also with Caps Lock on or on a keyboard without Latin letters. */
export const keyOf = ({ key, code, shiftKey }: Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey'>) => {
  if (key.length > 1) return key
  const byPlace = key > '~'
  if (shiftKey) return byPlace && SIGNS[code] || (byPlace && code.startsWith('Key') ? code.slice(3) : key).toUpperCase()
  return (byPlace && code.startsWith('Key') ? code.slice(3) : key).toLowerCase()
}

const VOLUME_STEP = 0.05

/** What a shortcut acts on. */
type Controls = {
  player: PlayerStore
  toggleFullscreen: () => void
  toggleShortcutList: () => void
  format: (label: Exclude<Label, `${string}{${string}`>) => string
}

export type Shortcut = {
  id: ShortcutId
  /** Its name in the list, which leaves out one without. */
  label?: Exclude<Label, `${string}{${string}`>
  /** Each as `KeyboardEvent.key` has it. */
  keys: readonly string[]
  /** Whether it goes on while the key is held. */
  repeats?: boolean
  /** Whether it would do something now. If not, the list leaves it out and the key is the page's. */
  available: (player: PlayerStore) => boolean
  run: (controls: Controls, key: string, keyIndex: number) => void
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
    id: 'playOrPause',
    label: LABELS.playOrPause,
    keys: ['k', ' '],
    available: (player) => !!mediaOf(player),
    run: ({ player }) => togglePlayerPlayback(player),
  },
  {
    id: 'mute',
    label: LABELS.mute,
    keys: ['m'],
    available: (player) => player.volumeAvailability !== 'unavailable',
    run: ({ player }) => keepVolume(player, player.toggleMuted),
  },
  {
    id: 'fullScreen',
    label: LABELS.fullScreen,
    keys: ['f'],
    available: (player) => !player.inPictureInPictureWindow,
    run: ({ toggleFullscreen }) => toggleFullscreen(),
  },
  {
    id: 'skip',
    label: LABELS.skip,
    keys: ['ArrowLeft', 'ArrowRight'],
    repeats: true,
    available: (player) => !!seekWindow(player),
    run: ({ player }, _key, keyIndex) => {
      // Where the playhead is going. A seek waiting for its data is only in `seekingTo`, and the store hears of a seek
      // set in this task on the element's queued `seeking`, while the element already reads its target (Chrome 156
      // and Firefox 153, 2026-11-21). Off `state`: the store has a getter only for the fields it was created with.
      const step = clampSeekStep(player.state.seekStep ?? DEFAULT_SEEK_STEP)
      const from = player.state.seekingTo ?? mediaOf(player)!.currentTime
      jumpTo(player, clampToWindow(seekWindow(player)!, from + (keyIndex === 1 ? step : -step)))
    },
  },
  {
    id: 'volume',
    label: LABELS.volume,
    keys: ['ArrowUp', 'ArrowDown'],
    repeats: true,
    available: (player) => player.volumeAvailability === 'available',
    run: ({ player }, _key, keyIndex) => stepVolume(player, keyIndex === 0 ? 1 : -1),
  },
  {
    id: 'oneFrame',
    label: LABELS.oneFrame,
    keys: ['<', '>'],
    repeats: true,
    available: (player) => !!player.state.stepFrame && !!mediaOf(player)?.readyState,
    run: ({ player }, _key, keyIndex) => player.state.stepFrame!(keyIndex === 1 ? 1 : -1),
  },
  {
    id: 'cycleSubtitles',
    label: LABELS.cycleSubtitles,
    keys: ['c'],
    available: (player) => player.state.subtitleTracks.length > 0,
    run: ({ player, format }) => {
      const tracks = player.state.subtitleTracks.filter((track) => !track.disabled)
      if (!tracks.length) return
      const current = player.state.selectedSubtitleTrack
      const idx = current === undefined ? -1 : tracks.findIndex((track) => track.id === current)
      const next = idx + 1 < tracks.length ? tracks[idx + 1] : undefined
      const label = next ? next.label : (player.state.subtitleOffLabel ?? format(LABELS.subtitlesOff))
      const result = player.state.selectSubtitleTrack(next?.id)
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        void (result as Promise<unknown>).then(() => player.state.showToast?.(label), () => {})
      } else {
        player.state.showToast?.(label)
      }
    },
  },
  {
    id: 'fillScreen',
    label: LABELS.fillScreen,
    keys: ['w'],
    available: (player) => !!player.state.picture,
    run: ({ player }) => {
      const picture = player.state.picture
      picture?.setFill(!picture.fill)
    },
  },
  {
    id: 'saveScreenshot',
    label: LABELS.saveScreenshot,
    keys: ['x', 'X'],
    available: (player) => !!player.state.snapshot && !!mediaOf(player)?.readyState,
    run: ({ player }, _key, keyIndex) => {
      const snapshot = player.state.snapshot!
      const includeSubtitles = keyIndex === 0 && snapshot.hasSubtitles
      void snapshot.capture(includeSubtitles).catch(() => {})
    },
  },
  {
    id: 'statsOverlay',
    label: LABELS.statsForNerds,
    keys: ['I'],
    available: (player) => !!player.state.statsOverlay && !!mediaOf(player)?.readyState,
    run: ({ player }) => player.state.statsOverlay?.toggle(),
  },
  {
    id: 'shortcutList',
    keys: ['?'],
    available: () => true,
    run: ({ toggleShortcutList }) => toggleShortcutList(),
  },
]

const SHORTCUT_IDS = new Set<string>(SHORTCUTS.map(({ id }) => id))

const isValidKey = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 32

/** Validates a stored `keybinds` object into clean shortcut overrides. */
export const normalizeKeybinds = (value: unknown): Record<string, string[]> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, string[]> = {}
  const used = new Set<string>()
  for (const [id, rawKeys] of Object.entries(value)) {
    if (!SHORTCUT_IDS.has(id) || id === 'shortcutList') continue
    const shortcut = SHORTCUTS.find((entry) => entry.id === id)
    if (!shortcut || !Array.isArray(rawKeys) || rawKeys.length !== shortcut.keys.length) continue
    if (!rawKeys.every((key) => isValidKey(key) && !RESERVED_KEYS.has(key))) continue
    if (rawKeys.some((key) => used.has(key))) continue
    if (new Set(rawKeys).size !== rawKeys.length) continue
    for (const key of rawKeys) used.add(key)
    out[id] = [...rawKeys]
  }
  return out
}

/** Returns the effective keys for a shortcut after applying custom overrides. */
export const resolveShortcutKeys = (
  shortcut: Pick<Shortcut, 'id' | 'keys'>,
  keybinds?: Readonly<Record<string, readonly string[]>>,
): readonly string[] => {
  if (shortcut.id === 'shortcutList') return shortcut.keys
  const override = keybinds?.[shortcut.id]
  return override?.length ? override : shortcut.keys
}

/** Resolves a normalized key press to its matching shortcut and slot index (custom overrides take precedence). */
export const findShortcutForKey = (
  key: string,
  keybinds?: Readonly<Record<string, readonly string[]>>,
): { shortcut: Shortcut, keyIndex: number } | undefined => {
  // Check custom overrides first so reassigning a key from another shortcut's default wins unambiguously.
  if (keybinds) {
    for (const shortcut of SHORTCUTS) {
      if (shortcut.id === 'shortcutList') continue
      const override = keybinds[shortcut.id]
      if (!override?.length) continue
      const keyIndex = override.indexOf(key)
      if (keyIndex >= 0) return { shortcut, keyIndex }
    }
  }
  for (const shortcut of SHORTCUTS) {
    if (keybinds?.[shortcut.id]?.length) continue
    const keyIndex = shortcut.keys.indexOf(key)
    if (keyIndex >= 0) return { shortcut, keyIndex }
  }
  return undefined
}

/** Assigns `newKey` to slot `index` of shortcut `id`, rejecting reserved keys and stripping duplicate custom bindings. */
export const setShortcutKeybind = (
  keybinds: Readonly<Record<string, readonly string[]>>,
  id: string,
  index: number,
  newKey: string,
): Record<string, string[]> => {
  const next: Record<string, string[]> = {}
  for (const [k, v] of Object.entries(keybinds)) next[k] = [...v]
  if (!SHORTCUT_IDS.has(id) || id === 'shortcutList' || RESERVED_KEYS.has(newKey) || !isValidKey(newKey)) {
    return next
  }
  const target = SHORTCUTS.find((shortcut) => shortcut.id === id)
  if (!target || index < 0 || index >= target.keys.length) return next
  // Remove conflicting bindings from other custom overrides first.
  for (const [otherId, keys] of Object.entries(next)) {
    if (otherId === id) continue
    const other = SHORTCUTS.find((s) => s.id === otherId)
    if (!other) { delete next[otherId]; continue }
    const otherUsed = new Set<string>([newKey])
    for (const [k, vals] of Object.entries(next)) if (k !== otherId && k !== id) for (const v of vals) otherUsed.add(v)
    const filtered = keys.map((k, slot) => k === newKey ? (other.keys[slot] ?? '') : k)
    if (filtered.includes('') || new Set(filtered).size !== filtered.length || filtered.some((k, slot) => k !== keys[slot] && otherUsed.has(k))) {
      delete next[otherId]
    } else if (filtered.every((k, slot) => k === other.keys[slot])) {
      delete next[otherId]
    } else {
      next[otherId] = filtered
    }
  }
  const current = [...resolveShortcutKeys(target, next)]
  current[index] = newKey
  if (current.every((k, slot) => k === target.keys[slot])) delete next[id]
  else next[id] = current
  return next
}
