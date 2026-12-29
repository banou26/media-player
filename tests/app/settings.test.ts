import type { Cloud, Together } from '../../src/settings/store'

import { describe, expect, it, vi } from 'vite-plus/test'

import { createSettings } from '../../src/settings/store'

const NOT_FOUND = new Error('not found')
const CONFLICT = new Error('conflict')

/** One account's storage, shared by every device given it. */
const createAccount = (values?: Record<string, unknown>) => {
  let stamp = 0
  let stored = values && { text: JSON.stringify({ file: 'first', values }), updatedAt: '0' }
  const account = {
    state: 'connected' as Awaited<ReturnType<Cloud['availability']>>,
    unlocked: true,
    reads: 0,
    failure: undefined as Error | undefined,
    /** Times FKN put its unlock card up, as it does for a read or a write without the key. */
    cards: 0,
    /** Runs between a read and what follows it. */
    afterRead: async () => {},
    beforeWrite: async () => {},
    values: () => stored && JSON.parse(stored.text).values,
    text: () => stored?.text,
    put: (text: string) => { stored = { text, updatedAt: String(++stamp) } },
  }
  const fs = {
    availability: async () => account.state,
    encryption: async () => ({ unlocked: account.unlocked, enrolled: true, keyEpoch: 1 }),
    readFileSealed: async () => {
      account.reads++
      if (!account.unlocked) account.cards++
      if (account.failure) throw account.failure
      const read = stored
      await account.afterRead()
      if (!read) throw NOT_FOUND
      return { data: new TextEncoder().encode(read.text), sealedAt: null, updatedAt: read.updatedAt }
    },
    isNotFound: (cause: unknown) => cause === NOT_FOUND,
    isConflict: (cause: unknown) => cause === CONFLICT,
    promises: {
      writeFile: async (_: unknown, text: unknown, options?: { ifUpdatedAt?: string | null }) => {
        await account.beforeWrite()
        if (!account.unlocked) account.cards++
        if (options && options.ifUpdatedAt !== (stored?.updatedAt ?? null)) throw CONFLICT
        account.put(String(text))
        return String(stamp)
      },
    },
  } as unknown as Cloud
  return Object.assign(account, { fs })
}

/** A browser's localStorage, which outlives the page. */
const createBrowser = () => {
  const items = new Map<string, string>()
  const storage = { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value) } } as Storage
  let last: Promise<unknown> = Promise.resolve()
  const together: Together = (sync) => {
    const run = last.then(sync)
    last = run.catch(() => {})
    return run
  }
  return { storage, open: () => createSettings(storage, together) }
}

describe('player settings on one device', () => {
  it('are there at once in the next visit, and in every open tab', () => {
    const browser = createBrowser()
    const first = browser.open()
    const second = browser.open()
    first.change({ subtitleSize: 1.5 })
    second.change({ muted: true })
    expect(browser.open().get()).toEqual({ subtitleSize: 1.5, muted: true })
    const told = vi.fn()
    first.subscribe(told)
    first.refresh()
    expect(first.get()).toEqual({ subtitleSize: 1.5, muted: true })
    expect(told).toHaveBeenCalledTimes(1)
  })

  it('leave out what a damaged or newer file holds', () => {
    const { storage, open } = createBrowser()
    storage.setItem('player-settings', JSON.stringify({ device: {
      volume: 4, muted: 'yes', subtitleSize: null, subtitlePosition: { x: 2, y: 0 }, subtitleLanguage: null, subtitleBackground: 0, hologram: true,
      soundPreset: 'moreBass', videoLayer: null, cadence: 'auto',
    } }))
    expect(open().get()).toEqual({ subtitleLanguage: null, subtitleBackground: 0, videoLayer: null })
    for (const soundPreset of ['clearerVoices', 'lessBass', 'softerHighs', null]) {
      storage.setItem('player-settings', JSON.stringify({ device: { soundPreset } }))
      expect(open().get()).toEqual({ soundPreset })
    }
    storage.setItem('player-settings', 'not json')
    expect(open().get()).toEqual({})
  })

  it('know a language, and never the title or the file a track was named by', () => {
    const settings = createBrowser().open()
    settings.change({ audioLanguage: 'jpn', subtitleLanguage: 'French (Canada)' })
    expect(settings.get()).toEqual({ audioLanguage: 'ja', subtitleLanguage: 'fr-CA' })
    // subtitles stay on: the next file starts on its own first ones
    settings.change({ subtitleLanguage: 'Our.Holiday.2019.1080p' })
    expect(settings.get()).toEqual({ audioLanguage: 'ja', subtitleLanguage: '' })
    settings.change({ subtitleLanguage: null })
    expect(settings.get()).toEqual({ audioLanguage: 'ja', subtitleLanguage: null })
  })

  it('start over from a damaged account copy, and still reach the account', async () => {
    const { storage, open } = createBrowser()
    storage.setItem('player-settings', JSON.stringify({ device: { muted: true }, account: { file: 'first' } }))
    const settings = open()
    expect(settings.get()).toEqual({ muted: true })
    const account = createAccount({ subtitleSize: 2 })
    await settings.connect(account.fs)
    expect([settings.place(), settings.get()]).toEqual(['account', { muted: true, subtitleSize: 2 }])
  })

  it('hold in a full storage, until the page closes', () => {
    const { storage, open } = createBrowser()
    open().change({ muted: true })
    const settings = open()
    storage.setItem = () => { throw new DOMException('full', 'QuotaExceededError') }
    settings.change({ muted: false })
    settings.change({ volume: 0.5 })
    expect(settings.get()).toEqual({ muted: false, volume: 0.5 })
  })

  it('work without any storage, until the page closes', () => {
    const settings = createSettings({ getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } } as unknown as Storage, work => work())
    settings.change({ volume: 0.5 })
    settings.change({ muted: true })
    expect(settings.get()).toEqual({ volume: 0.5, muted: true })
  })
})

describe('Cadence settings', () => {
  const original = { preset: 'custom', checks: { edgeDepth: 8 }, pictureRate: 48 }

  it('keeps a new rate when a second tab changes only blur before the storage event', () => {
    const browser = createBrowser()
    const first = browser.open()
    first.change({ cadence: original })
    const second = browser.open()
    first.change({ cadence: { ...original, pictureRate: 120 } })
    second.change({ cadence: { ...original, motionBlur: 'light' } })
    expect(browser.open().get().cadence).toEqual({ ...original, pictureRate: 120, motionBlur: 'light' })
  })

  it('leaves checks from a newer player intact on a rate change', async () => {
    const latest = { ...original, checks: { edgeDepth: 8, futureCheck: 1 } }
    const account = createAccount({ cadence: latest })
    const settings = createBrowser().open()
    await settings.connect(account.fs)
    settings.change({ cadence: { ...original, pictureRate: 36 } })
    await settings.sync()
    expect(account.values().cadence).toEqual({ ...latest, pictureRate: 36 })
  })

  it('keeps independent edits and resets from two devices, including after a reload', async () => {
    const account = createAccount({ cadence: { ...original, future: 7 } })
    const browser = createBrowser()
    const phone = browser.open()
    const laptop = createBrowser().open()
    await Promise.all([phone.connect(account.fs), laptop.connect(account.fs)])
    phone.change({ cadence: { ...original, pictureRate: 120 } })
    laptop.change({ cadence: { ...original, motionBlur: 'sphinx30' } })
    await Promise.all([phone.sync(), laptop.sync()])
    await phone.sync()
    const both = { ...original, future: 7, pictureRate: 120, motionBlur: 'sphinx30' }
    expect(account.values().cadence).toEqual(both)
    expect(browser.open().get().cadence).toEqual(both)
    await laptop.sync()
    phone.change({ cadence: { ...both, pictureRate: undefined } })
    laptop.change({ cadence: { ...both, motionBlur: undefined, bufferMs: 450 } })
    await phone.sync()
    await laptop.sync()
    await phone.sync()
    expect(browser.open().get().cadence).toEqual({ preset: 'custom', checks: { edgeDepth: 8 }, future: 7, bufferMs: 450 })
  })

  it('keeps the account profile when blur is first chosen as the account opens', async () => {
    const account = createAccount({ cadence: original })
    const settings = createBrowser().open()
    account.afterRead = async () => {
      account.afterRead = async () => {}
      settings.change({ cadence: { preset: 'auto', checks: {}, motionBlur: 'light' } })
    }
    await settings.connect(account.fs)
    expect(settings.get().cadence).toEqual({ ...original, motionBlur: 'light' })
    await settings.flush()
    expect(account.values().cadence).toEqual({ ...original, motionBlur: 'light' })
  })

  it.for([false, true])('compares the first edit with the rate the menu already showed, reset %s', async reset => {
    const browser = createBrowser()
    browser.storage.setItem('media-player.cadence.settings', JSON.stringify(original))
    const incoming = { ...original, checks: { edgeDepth: 12 }, pictureRate: 120 }
    const account = createAccount({ cadence: incoming })
    const settings = browser.open()
    settings.change({ cadence: { ...original, motionBlur: 'light', pictureRate: reset ? undefined : 48 } })
    await settings.connect(account.fs)
    expect(account.values().cadence).toEqual({
      preset: 'custom', checks: incoming.checks, motionBlur: 'light', ...!reset && { pictureRate: 120 },
    })
  })

  it('keeps a cleared edge depth when a second device changes fallback', async () => {
    const account = createAccount({ cadence: { ...original, checks: { edgeDepth: 8, futureCheck: 1 } } })
    const [phone, laptop] = [createBrowser().open(), createBrowser().open()]
    await Promise.all([phone.connect(account.fs), laptop.connect(account.fs)])
    phone.change({ cadence: { ...original, checks: {} } })
    laptop.change({ cadence: { ...original, checks: { edgeDepth: 8, fallback: false } } })
    await phone.sync()
    await laptop.sync()
    expect(account.values().cadence).toEqual({ ...original, checks: { futureCheck: 1, fallback: false } })
  })

  it('applies an edit during a write on top of the incoming rate', async () => {
    const account = createAccount({ cadence: original })
    const settings = createBrowser().open()
    await settings.connect(account.fs)
    account.put(JSON.stringify({ file: 'first', values: { cadence: { ...original, pictureRate: 40 } } }))
    settings.change({ muted: true })
    account.beforeWrite = async () => {
      account.beforeWrite = async () => {}
      settings.change({ cadence: { ...original, motionBlur: 'light' } })
    }
    await settings.sync()
    await settings.flush()
    expect(account.values()).toEqual({ muted: true, cadence: { ...original, pictureRate: 40, motionBlur: 'light' } })
  })
})

describe('player settings in an account', () => {
  it('start from the account at the first sign in, and this device only fills the gaps', async () => {
    const account = createAccount({ subtitleSize: 2 })
    const browser = createBrowser()
    browser.open().change({ subtitleSize: 1, ambientMode: false })
    const settings = browser.open()
    await settings.connect(account.fs)
    expect(settings.place()).toBe('account')
    expect(settings.get()).toEqual({ subtitleSize: 2, ambientMode: false })
    expect(account.values()).toEqual({ subtitleSize: 2, ambientMode: false })
  })

  it('keep what was chosen while the account had not answered yet', async () => {
    const account = createAccount({ subtitleSize: 2, muted: true })
    const settings = createBrowser().open()
    account.afterRead = async () => {
      account.afterRead = async () => {}
      settings.change({ subtitleSize: 1 })
    }
    await settings.connect(account.fs)
    expect(settings.get()).toEqual({ subtitleSize: 1, muted: true })
    expect(account.values()).toEqual({ subtitleSize: 1, muted: true })
  })

  it('take over what an earlier version kept, under what is known here and in the account', async () => {
    const settings = createBrowser().open()
    settings.change({ ambientMode: true })
    settings.adopt({ ambientMode: false, volume: 0.25, muted: true })
    expect(settings.get()).toEqual({ ambientMode: true, volume: 0.25, muted: true })
    const account = createAccount({ volume: 0.5 })
    await settings.connect(account.fs)
    expect(account.values()).toEqual({ volume: 0.5, ambientMode: true, muted: true })
  })

  it('create the file in an account that has none', async () => {
    const account = createAccount()
    const settings = createBrowser().open()
    settings.change({ volume: 0.4 })
    await settings.connect(account.fs)
    expect(account.values()).toEqual({ volume: 0.4 })
  })

  it('keep what two devices changed at the same time, and what a newer player wrote', async () => {
    const account = createAccount({ hologram: 'on' })
    const [phone, laptop] = [createBrowser().open(), createBrowser().open()]
    await Promise.all([phone.connect(account.fs), laptop.connect(account.fs)])
    phone.change({ subtitleSize: 1.5 })
    laptop.change({ normalizeVolume: false })
    await Promise.all([phone.sync(), laptop.sync()])
    await phone.sync()
    expect(account.values()).toEqual({ hologram: 'on', subtitleSize: 1.5, normalizeVolume: false })
    expect(phone.get()).toEqual({ subtitleSize: 1.5, normalizeVolume: false })

    account.put(JSON.stringify({ file: 'first', values: {}, holograms: [1] }))
    phone.change({ muted: true })
    await phone.sync()
    expect(JSON.parse(account.text()!)).toEqual({ file: 'first', values: { muted: true }, holograms: [1] })
  })

  it('send what was changed offline once the account answers, after a reload too', async () => {
    const account = createAccount({ subtitleSize: 1 })
    const browser = createBrowser()
    await browser.open().connect(account.fs)
    account.failure = new Error('storage: api unreachable')
    const offline = browser.open()
    await offline.connect(account.fs)
    expect(offline.place()).toBe('unreachable')
    offline.change({ subtitleSize: 2 })
    account.put(JSON.stringify({ file: 'first', values: { subtitleSize: 1, muted: true } }))
    account.failure = undefined

    const later = browser.open()
    expect(later.get()).toEqual({ subtitleSize: 2 })
    await later.connect(account.fs)
    expect(account.values()).toEqual({ subtitleSize: 2, muted: true })
  })

  it('do not lose a change made while the last one is on its way', async () => {
    const account = createAccount({})
    const settings = createBrowser().open()
    await settings.connect(account.fs)
    settings.change({ subtitleSize: 1.5 })
    account.beforeWrite = async () => {
      account.beforeWrite = async () => {}
      settings.change({ subtitleSize: 1.6, muted: true })
    }
    await settings.sync()
    expect(settings.get()).toEqual({ subtitleSize: 1.6, muted: true })
    await settings.flush()
    expect(account.values()).toEqual({ subtitleSize: 1.6, muted: true })
  })

  it('give the device its own settings back at a sign out, and the next account none of the first', async () => {
    const [hers, his] = [createAccount({ subtitleLanguage: 'fr' }), createAccount()]
    his.put(JSON.stringify({ file: 'second', values: {} }))
    const settings = createBrowser().open()
    settings.change({ ambientMode: true })
    await settings.connect(hers.fs)
    settings.change({ audioLanguage: 'ja' })
    await settings.sync()

    await settings.connect(his.fs)
    expect(settings.get()).toEqual({ ambientMode: true })
    expect(his.values()).toEqual({ ambientMode: true })
    his.state = 'disconnected'
    await settings.accountChanged({ switched: true })
    expect([settings.place(), settings.get()]).toEqual(['device', { ambientMode: true }])
  })

  it('never write one account\'s settings into another that was signed in meanwhile', async () => {
    const [hers, his] = [createAccount({ subtitleLanguage: 'fr' }), createAccount({ subtitleLanguage: 'de' })]
    his.put(JSON.stringify({ file: 'second', values: { subtitleLanguage: 'de' } }))
    const settings = createBrowser().open()
    await settings.connect(hers.fs)
    settings.change({ audioLanguage: 'ja' })
    // the same library object answers for whichever account is signed in
    let current = hers
    const fs = new Proxy(hers.fs, { get: (_, name) => current.fs[name as keyof Cloud] })
    hers.afterRead = async () => {
      current = his
      void settings.accountChanged({ switched: true })
    }
    await settings.connect(fs)
    await settings.sync()
    expect(his.values()).toEqual({ subtitleLanguage: 'de' })
    expect(settings.get()).toEqual({ subtitleLanguage: 'de' })
  })

  it('show and change nothing of the last account once another is signed in, even a locked one', async () => {
    const [hers, his] = [createAccount({ subtitleLanguage: 'fr', muted: false }), createAccount({})]
    const settings = createBrowser().open()
    let current = hers
    // the same library object answers for whichever account is signed in
    await settings.connect(new Proxy(hers.fs, { get: (_, name) => current.fs[name as keyof Cloud] }))
    current = his
    his.unlocked = false
    await settings.accountChanged({ switched: true })
    expect([settings.place(), settings.get()]).toEqual(['locked', {}])
    settings.change({ muted: true })

    current = hers
    await settings.accountChanged({ switched: true })
    expect(hers.values()).toEqual({ subtitleLanguage: 'fr', muted: false })
  })

  it.for(['afterRead', 'beforeWrite'] as const)('forget an account that was left on the way, %s', async moment => {
    const [hers, his] = [createAccount({ subtitleLanguage: 'fr' }), createAccount({})]
    his.unlocked = false
    const settings = createBrowser().open()
    let current = hers
    await settings.connect(new Proxy(hers.fs, { get: (_, name) => current.fs[name as keyof Cloud] }))
    settings.change({ audioLanguage: 'ja' })
    let left: Promise<void> | undefined
    hers[moment] = async () => {
      hers[moment] = async () => {}
      current = his
      left = settings.accountChanged({ switched: true })
    }
    await settings.sync()
    await left
    expect([settings.place(), settings.get()]).toEqual(['locked', {}])
  })

  it('keep what was changed offline when the same account signs in again', async () => {
    const account = createAccount({ subtitleSize: 1 })
    const browser = createBrowser()
    await browser.open().connect(account.fs)
    account.state = 'unknown'
    const settings = browser.open()
    await settings.connect(account.fs)
    settings.change({ subtitleSize: 2 })
    account.state = 'connected'
    // FKN calls a first sign in a switch as well, from nobody
    await settings.accountChanged({ switched: true })
    expect(account.values()).toEqual({ subtitleSize: 2 })
  })

  it('ask for no key the person has not offered, for a file whose key was reset elsewhere', async () => {
    const account = createAccount({ muted: true })
    const settings = createBrowser().open()
    await settings.connect(account.fs)
    account.failure = new Error('fkn:e2e-stale-epoch: this file is encrypted under a previous key you reset')
    // FKN drops the old key as it finds out, which is during the read
    const { readFileSealed } = account.fs
    account.fs.readFileSealed = path => {
      const read = readFileSealed(path)
      account.unlocked = false
      return read
    }
    await settings.sync()
    expect([settings.place(), account.cards]).toEqual(['locked', 0])
  })

  it('try again by themselves when the account could not be reached', async () => {
    vi.useFakeTimers()
    try {
      const account = createAccount({})
      const settings = createBrowser().open()
      await settings.connect(account.fs)
      account.failure = new Error('FKN: the broker was replaced while this call was pending; retry it')
      settings.change({ subtitleSize: 2 })
      await vi.advanceTimersByTimeAsync(1_000)
      expect([settings.place(), account.values()]).toEqual(['unreachable', {}])
      account.failure = undefined
      await vi.advanceTimersByTimeAsync(60_000)
      expect([settings.place(), account.values()]).toEqual(['account', { subtitleSize: 2 }])
      const { reads } = account
      await vi.advanceTimersByTimeAsync(600_000)
      expect(account.reads).toBe(reads)
    } finally {
      vi.useRealTimers()
    }
  })

  it('read nothing from a locked account, which would raise its unlock card', async () => {
    const account = createAccount({ muted: true })
    account.unlocked = false
    const settings = createBrowser().open()
    await settings.connect(account.fs)
    expect([settings.place(), account.reads, settings.get()]).toEqual(['locked', 0, {}])
    account.unlocked = true
    await settings.sync()
    expect([settings.place(), settings.get()]).toEqual(['account', { muted: true }])
  })

  it('leave a damaged file alone, and write anew one whose key was reset', async () => {
    const account = createAccount({ muted: true })
    const settings = createBrowser().open()
    await settings.connect(account.fs)
    account.put('{"broken')
    settings.change({ volume: 0.2 })
    await settings.sync()
    expect([settings.place(), account.text()]).toEqual(['unreachable', '{"broken'])

    account.failure = new Error('fkn:e2e-stale-epoch: this file is encrypted under a previous key you reset')
    await settings.sync()
    expect([settings.place(), account.values()]).toEqual(['account', { muted: true, volume: 0.2 }])
  })
})
