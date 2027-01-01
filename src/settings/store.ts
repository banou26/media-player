import type { PlayerSettings } from '@banou/media-player'

import { SOUND_PRESETS } from '../lib/audio/sound-presets'
import { readPreferences, storedPreferences } from '../lib/cadence/preferences'
import { SUBTITLE_FONT_PRESETS } from '../lib/engine/subtitle-format'
import { languageTag } from '../lib/language'
import { normalizeKeybinds } from '../lib/react/shortcuts'
import { SUBTITLE_RENDER_HEIGHTS } from '../lib/utils/external-subtitles'
import { MAX_SEEK_STEP, MIN_SEEK_STEP } from '../lib/utils/seek-window'

/** The FKN account storage, as `@fkn/lib/cloud/fs` gives it. */
export type Cloud = Pick<typeof import('@fkn/lib/cloud/fs'),
  'availability' | 'encryption' | 'readFileSealed' | 'isNotFound' | 'isConflict'> & {
  promises: Pick<typeof import('@fkn/lib/cloud/fs')['promises'], 'writeFile'>
}

/** Where the settings are kept: on this device alone, or in the account as well. */
export type Place = 'device' | 'account' | 'locked' | 'unreachable'

/** Runs one sync at a time, over all open tabs. */
export type Together = (sync: () => Promise<Place | undefined>) => Promise<Place | undefined>

type Values = Record<string, unknown>
/**
 * What this browser remembers. The account's copy is kept beside the device's own, which comes back at a sign out, and
 * `base` is that copy as last read, so an edit made while offline is still known as one. `file` tells accounts apart.
 */
type Saved = { device: Values, account?: { file: string, base: Values, values: Values } }

const PATH = 'settings/v1/settings.json'
const KEY = 'player-settings'
const ANSWER_MS = 10_000
const SEND_MS = 500
const RETRY_MS = 30_000

const isRecord = (value: unknown): value is Values => !!value && typeof value === 'object' && !Array.isArray(value)
const isBoolean = (value: unknown) => typeof value === 'boolean'
const isText = (value: unknown) => typeof value === 'string' && value.length < 200
const isWithin = (low: number, high: number) => (value: unknown) => typeof value === 'number' && value >= low && value <= high
const isShare = isWithin(0, 1)

const CHECKS: { [Name in keyof Required<PlayerSettings>]: (value: unknown) => boolean } = {
  volume: isShare,
  muted: isBoolean,
  normalizeVolume: isBoolean,
  soundPreset: value => value === null || SOUND_PRESETS.some(preset => preset === value),
  ambientMode: isBoolean,
  autoplayNext: isBoolean,
  audioLanguage: isText,
  subtitleLanguage: value => value === null || isText(value),
  alwaysShowSubtitles: isBoolean,
  pauseOnHidden: isBoolean,
  autoPictureInPicture: isBoolean,
  seekStep: value => typeof value === 'number' && Number.isInteger(value) && value >= MIN_SEEK_STEP && value <= MAX_SEEK_STEP,
  keybinds: value => isRecord(value) && Object.keys(value).length === Object.keys(normalizeKeybinds(value)).length
    && Object.entries(value).every(([k, v]) => Array.isArray(v) && JSON.stringify(v) === JSON.stringify(normalizeKeybinds({ [k]: v })[k])),
  minimalUi: isBoolean,
  subtitleSize: isWithin(0.5, 2),
  subtitleBackground: isShare,
  subtitlePosition: value => value === null || isRecord(value) && isShare(value.x) && isShare(value.y),
  simpleSubtitles: isBoolean,
  subtitleRenderHeight: value => typeof value === 'number' && SUBTITLE_RENDER_HEIGHTS.some(height => height === value),
  subtitleFont: value => SUBTITLE_FONT_PRESETS.some(preset => preset === value),
  videoLayer: value => value === null || isText(value),
  cadence: isRecord,
}

/** What this version understands. The rest stays in the file, for the newer player that wrote it. */
const understood = (values: Values): PlayerSettings =>
  Object.fromEntries(Object.entries(values).filter(([name, value]) => CHECKS[name as keyof PlayerSettings]?.(value)))

/** Languages as tags. A track that names none is reported by its title, which can be a file's name, so that stays out. */
const tagged = ({ ...change }: PlayerSettings) => {
  for (const name of ['audioLanguage', 'subtitleLanguage'] as const) if (change[name]) change[name] = languageTag(change[name]) ?? ''
  return change
}

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)
const changesSince = (base: Values, values: Values) =>
  Object.fromEntries(Object.entries(values).filter(([name, value]) => !same(base[name], value)))
const valuesOf = ({ device, account }: Saved) => account?.values ?? device

// Resetting an optional control removes its key from saved JSON. Keep fields only a newer player understands.
const editedFields = (latest: Values, before: Values, after: Values) => {
  const result = { ...latest, ...changesSince(before, after) }
  for (const key of Object.keys(before)) if (!Object.hasOwn(after, key)) delete result[key]
  return result
}

const within = async <T>(answer: Promise<T>) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('FKN did not answer')), ANSWER_MS) })
  try {
    return await Promise.race([answer, late])
  } finally {
    clearTimeout(timer)
  }
}

/** A file whose encryption key the person has since reset never opens again, so it is written anew. */
const isLost = (cause: unknown) => cause instanceof Error && /^fkn:e2e-(stale-epoch|retired-format)/.test(cause.message)

type Remote = { file?: string, values: Values, rest?: Values, updatedAt: string | null, lost?: boolean }
const readRemote = async (fs: Cloud): Promise<Remote> => {
  try {
    const { data, updatedAt } = await within(fs.readFileSealed(PATH))
    const { file, values, ...rest } = JSON.parse(new TextDecoder().decode(data))
    if (typeof file !== 'string' || !isRecord(values) || !updatedAt) throw new Error('Unknown settings file')
    return { file, values, rest, updatedAt }
  } catch (cause) {
    if (fs.isNotFound(cause)) return { values: {}, updatedAt: null }
    if (isLost(cause)) return { values: {}, updatedAt: null, lost: true }
    throw cause
  }
}

/**
 * A person's player settings: read at once from this browser, then kept in step with their FKN account, where the
 * website, the installed app and every app that embeds the player find the same file.
 */
export const createSettings = (storage: Storage | undefined, together: Together) => {
  const applyChanges = (latest: Values, base: Values, change: Values) => {
    const next = { ...latest, ...change }
    if (isRecord(latest.cadence) && isRecord(change.cadence)) {
      // Cadence reports the whole profile. With no saved profile the menu starts from the browser's own choices.
      const previous = isRecord(base.cadence) ? base.cadence : storage ? storedPreferences(storage) : null
      const { checks: oldChecks, ...before } = readPreferences(previous)
      const { checks, ...after } = readPreferences(change.cadence)
      const profile = editedFields(latest.cadence, before, after)
      if (!same(oldChecks, checks)) {
        profile.checks = editedFields(isRecord(profile.checks) ? profile.checks : {}, oldChecks, checks)
      }
      next.cadence = profile
    }
    return next
  }

  let memory: Saved = { device: {} }
  // read again before every change, or one tab would undo another's
  const load = (): Saved => {
    try {
      const { device, account } = JSON.parse(storage?.getItem(KEY) ?? '{}')
      if (isRecord(device)) memory = { device, account: isRecord(account?.base) && isRecord(account.values) ? account : undefined }
    } catch { /* A private window or a blocked frame keeps the settings until it closes. */ }
    return memory
  }
  /** The device's own values as this visit found them. The account outranks those, and what is chosen since outranks it. */
  let older = load().device
  let shown = understood(valuesOf(load()))
  /** Unknown until FKN has answered once. */
  let place: Place | undefined
  const listeners = new Set<() => void>()
  const tell = () => { for (const listener of listeners) listener() }
  const show = () => {
    const next = understood(valuesOf(load()))
    if (same(next, shown)) return
    shown = next
    tell()
  }
  const keep = (saved: Saved) => {
    memory = saved
    try { storage?.setItem(KEY, JSON.stringify(saved)) } catch { storage = undefined }
    show()
  }

  let cloud: Cloud | undefined
  let accounts = 0
  let sending: ReturnType<typeof setTimeout> | undefined
  const step = async (fs: Cloud): Promise<Place | undefined> => {
    const available = await within(fs.availability())
    if (available === 'disconnected') {
      const { device, account } = load()
      if (account) keep({ device })
      return 'device'
    }
    if (available !== 'connected') return 'unreachable'
    const isOpen = async () => (await within(fs.encryption())).unlocked
    if (!await isOpen()) return 'locked'

    for (let attempt = 1; ; attempt++) {
      const account = accounts
      const remote = await readRemote(fs)
      // that read made FKN drop the old key, and a write without one raises its unlock card
      if (remote.lost && !await isOpen()) return 'locked'
      const saved = load()
      const known = saved.account && (remote.lost || saved.account.file === remote.file) ? saved.account : undefined
      const values = !known ? applyChanges({ ...saved.device, ...remote.values }, older, changesSince(older, saved.device))
        : remote.lost ? known.values
          : applyChanges(remote.values, known.base, changesSince(known.base, known.values))
      const file = remote.file ?? crypto.randomUUID()
      // whoever is signed in now has a sync of their own waiting
      if (account !== accounts) return place
      if (!remote.file || Object.keys(changesSince(remote.values, values)).length) {
        const text = JSON.stringify({ ...remote.rest, file, values })
        const written: Promise<unknown> = remote.lost
          ? fs.promises.writeFile(PATH, text) : fs.promises.writeFile(PATH, text, { ifUpdatedAt: remote.updatedAt })
        try {
          await within(written)
        } catch (cause) {
          if (fs.isConflict(cause) && attempt < 3) continue
          throw cause
        }
        if (account !== accounts) return place
      }
      const now = load()
      const since = changesSince(valuesOf(saved), valuesOf(now))
      older = now.device
      keep({ device: now.device, account: { file, base: values, values: applyChanges(values, valuesOf(saved), since) } })
      if (Object.keys(since).length) send()
      return 'account'
    }
  }
  const sync = async () => {
    clearTimeout(sending)
    sending = undefined
    const fs = cloud
    if (!fs) return
    const next = await together(() => step(fs)).catch((): Place => 'unreachable')
    if (next === 'unreachable') sending ??= setTimeout(sync, RETRY_MS)
    if (next === place) return
    place = next
    tell()
  }
  const send = () => {
    clearTimeout(sending)
    sending = setTimeout(sync, SEND_MS)
  }

  return {
    get: () => shown,
    place: () => place,
    /** Whether this browser has met an account that nobody has signed out of since. */
    hasAccount: () => !!load().account,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /** Another tab saved something. */
    refresh: show,
    change: (change: PlayerSettings) => {
      const saved = load()
      const values = applyChanges(valuesOf(saved), shown, tagged(change))
      keep(saved.account ? { device: saved.device, account: { ...saved.account, values } } : { device: values })
      if (cloud && place !== 'device') send()
    },
    /** What an earlier version kept elsewhere, for the names this device has nothing for. */
    adopt: (former: PlayerSettings) => {
      const { device, account } = load()
      older = { ...tagged(former), ...device }
      keep({ device: older, account })
    },
    /** From here on the account is read and written, first of all now. */
    connect: (fs: Cloud) => {
      cloud = fs
      return sync()
    },
    sync,
    /** Another account may be signed in now, or none. One this page has met takes its settings along. */
    accountChanged: ({ switched }: { switched: boolean }) => {
      accounts++
      if (switched && (place === 'account' || place === 'locked')) {
        older = load().device
        keep({ device: older })
      }
      return sync()
    },
    /** The page is going away: what waits to be sent goes now. */
    flush: () => sending === undefined ? undefined : sync(),
  }
}
