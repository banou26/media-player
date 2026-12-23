// monkey.mjs <url> <seconds> <first seed>: walks through the site at random, as a person who tries everything would, and says what
// looks wrong: an error of the page, a film that stands still although it should play, a spinner that never goes, two films at once,
// what is left behind a closed player, a library that a reload changes. STEPS=<n> for each seed, ENGINE=firefox, ONLY=<seed>.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, firefox } from 'playwright'

const [, , url, seconds, first] = process.argv
const steps = Number(process.env.STEPS ?? 120)
const gecko = process.env.ENGINE === 'firefox'
const shots = 'test-results/monkey'
mkdirSync(shots, { recursive: true })
const file = name => join(import.meta.dirname, '../../public', name)
const films = [
  'test-video.mkv', 'test-video.mp4', 'normalizer-aac.mp4', 'normalizer-opus.webm', 'software-hi10.mkv', 'software-mpeg4.mkv', 'song.webm',
  'languages.mkv', 'anime-chapters.mkv', 'chapters.mkv', 'short-audio-tone.mkv', 'short-video-tone.mkv', 'picture-tall.mkv', 'picture-wide.mkv',
  'subtitle-subrip.mkv', 'subtitle-cjk.mkv', 'hdr-pq.mkv', 'native-hdr-pq.webm', 'software-silent.mkv', 'frame-step.mkv', 'normalizer-signal.wav',
  'long-gop.mkv', 'loud-tone.mkv', 'damaged-spot.mkv', 'damaged-hole.mkv', 'damaged-rest.mkv', 'damaged-own.mkv', 'cut-off.mp4',
]
const keys = [
  ' ', 'k', 'm', 'f', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '<', '>', '?', 'q', '/', 'Escape', 'Escape', 'Enter', 'Tab', 'Tab',
  'Shift+Tab', 'c', 'n', 'p', 'i', 'Home', 'End', '0', '5', '9', 'Delete', 'Control+a', 'PageDown', 'Shift+N', 'Shift+P',
]

const generator = seed => () => {
  seed = seed + 0x6d2b79f5 | 0
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
  return ((t ^ t >>> 14) >>> 0) / 4294967296
}

const used = new Map()
const told = new Map()

const setup = () => {
  const pool = async (kind, count) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('pool', { create: true })
    const dir = await root.getDirectoryHandle(kind, { create: true })
    if (!count) return dir
    const all = []
    for await (const entry of dir.values()) if (entry.kind === 'file') all.push(entry)
    return all.slice(0, count)
  }
  Object.assign(window, {
    contexts: [],
    showDirectoryPicker: () => pool(Math.random() < 0.5 ? 'Show' : 'Music'),
    showOpenFilePicker: () => pool('Show', 2),
  })
  for (const name of ['AudioContext']) {
    const Native = window[name]
    window[name] = class extends Native {
      constructor(...rest) {
        super(...rest)
        window.contexts.push(this)
      }
      note(what) { (this.notes ??= []).push(Math.round(performance.now()) + ' ' + what) }
      close() { this.note('close'); return super.close() }
      suspend() { this.note('suspend'); return super.suspend() }
      resume() { this.note('resume'); return super.resume() }
      createMediaElementSource(element) {
        this.note('route ' + this.state + (element.isConnected ? ' in the page' : ' out of it'))
        this.routed = element
        return super.createMediaElementSource(element)
      }
    }
  }
}

const look = page => page.evaluate(() => {
  const media = [...document.querySelectorAll('video, audio')].map(one => ({
    paused: one.paused, ended: one.ended, time: +one.currentTime.toFixed(2), duration: +(+one.duration).toFixed(1), ready: one.readyState,
    seeking: one.seeking, rate: one.playbackRate, error: one.error?.message, src: one.currentSrc.slice(0, 40),
    sound: (window.contexts ?? []).filter(({ routed }) => routed === one).map(({ state, notes, currentTime }) => [state, +currentTime.toFixed(1), ...notes.slice(-9)].join(', ')).join(' / '),
    buffered: Array.from({ length: one.buffered.length }, (_, i) => [+one.buffered.start(i).toFixed(1), +one.buffered.end(i).toFixed(1)]).join(' '),
  }))
  const stage = document.querySelector('.stage')
  return {
    app: !!document.querySelector('.player-app'),
    text: document.body.innerText.length,
    media,
    title: document.title,
    spinner: !!stage && [...stage.querySelectorAll('div')].some(one => getComputedStyle(one, '::after').animationIterationCount === 'infinite'
      && getComputedStyle(one, '::after').animationName !== 'none'),
    alerts: [...document.querySelectorAll('[role=alert]')].map(one => one.textContent).filter(Boolean),
    notes: [...document.querySelectorAll('.notifications > div')].map(one => one.textContent),
    dialogs: document.querySelectorAll('dialog[open]').length,
    wide: document.documentElement.scrollWidth - innerWidth,
    expanded: document.querySelector('.player-app')?.dataset.expanded,
  }
})

const targets = page => page.evaluate(() => {
  const found = []
  const all = 'button, a[href], [role^=menuitem], [role=option], [role=switch], [role=tab], summary, select, input:not([type=file]), textarea, video, .progress-bar, .title-block'
  for (const element of document.querySelectorAll(all)) {
    const box = element.getBoundingClientRect()
    if (box.width < 2 || box.height < 2 || element.disabled) continue
    const x = box.left + box.width / 2, y = box.top + box.height / 2
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue
    const hit = document.elementFromPoint(x, y)
    if (!hit || !(element.contains(hit) || hit.contains(element))) continue
    const name = (element.getAttribute('aria-label') || element.textContent || element.getAttribute('title') || element.className || element.tagName).trim().replace(/\s+/g, ' ')
    found.push({ x, y, name: name.slice(0, 40), kind: element.getAttribute('role') ?? element.tagName.toLowerCase(), left: box.left, width: box.width })
  }
  return found
})

const walk = async (browser, seed) => {
  const random = generator(seed)
  const pick = list => list[Math.floor(random() * list.length)]
  const trace = []
  const phone = random() < 0.15
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 780 } : { width: 1280, height: 800 }, hasTouch: phone && !gecko })
  await context.addInitScript(setup)
  let step = -1
  const report = async (kind, detail, page) => {
    const key = kind + '|' + String(detail).replace(/\d+(\.\d+)?/g, '#').slice(0, 160)
    told.set(key, (told.get(key) ?? 0) + 1)
    if (told.get(key) > 3) return
    console.log(`\nFOUND ${kind} (seed ${seed}, step ${step}): ${String(detail).slice(0, 900)}\n  ${trace.slice(process.env.ONLY ? -70 : -14).join(' | ')}`)
    if (page) await page.screenshot({ path: `${shots}/${seed}-${step}-${kind.replace(/\W+/g, '-')}.png`, timeout: 5000 }).catch(() => {})
  }
  const watch = page => {
    page.on('pageerror', error => { if (!/fetching of the wasm/.test(error.message)) void report('page error', error.stack ?? error.message, page) })
    page.on('console', message => {
      if (message.type() !== 'error') return
      const text = message.text()
      if (/Failed to load resource|net::ERR|ERR_FAILED|NetworkError|Cross-Origin Request Blocked|wasm streaming compile|falling back to ArrayBuffer|prepare wasm|fetching of the wasm|playback failed|codec frame size is not set|did not load in|postMessage/.test(text)) return
      void report('console error', text, page)
    })
    page.on('dialog', dialog => void dialog.accept().catch(() => {}))
    page.on('crash', () => void report('the page crashed', '', undefined))
    page.on('filechooser', chooser => {
      const some = [pick(films), pick(films)].map(file)
      trace.push('chooser ' + some.map(one => one.split('/').pop()))
      void chooser.setFiles(chooser.isMultiple() ? some : some.slice(0, 1)).catch(() => {})
    })
  }
  let mine = 1
  context.on('page', other => { if (mine) mine--; else setTimeout(() => void other.close().catch(() => {}), 300) })
  const page = await context.newPage()
  watch(page)
  const open = async (one, address = url) => {
    await one.goto(address)
    await one.locator('.player-app').waitFor({ timeout: 20_000 })
  }
  const baseline = () => page.workers().length
  try {
    await open(page)
    await page.evaluate(async folders => {
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('pool', { create: true })
      for (const [folder, names] of folders) {
        const dir = await root.getDirectoryHandle(folder, { create: true })
        for (const name of names) {
          const stream = await (await dir.getFileHandle(name, { create: true })).createWritable()
          await stream.write(await (await fetch('/' + name)).blob())
          await stream.close()
        }
      }
    }, [['Show', ['test-video.mkv', 'anime-chapters.mkv', 'languages.mkv', 'normalizer-aac.mp4']], ['Music', ['song.webm', 'normalizer-signal.wav']]])
    // the decoder is kept from here on, as it is for whoever has been here before
    await page.locator('input[type=file]').first().setInputFiles([file('software-hi10.mkv')])
    await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0, undefined, { timeout: 20_000 })
    await page.evaluate(() => document.querySelector('button[aria-label="Close player"]').click())
    await page.waitForTimeout(3000)
    const before = baseline()

    const actions = [
      [46, async () => {
        const list = await targets(page)
        if (!list.length) return
        const weights = list.map(one => 1 / (1 + (used.get(one.name) ?? 0)))
        let at = random() * weights.reduce((sum, one) => sum + one, 0)
        const target = list[weights.findIndex(one => (at -= one) <= 0)] ?? list[0]
        used.set(target.name, (used.get(target.name) ?? 0) + 1)
        trace.push(`click ${target.kind} "${target.name}"`)
        await page.mouse.move(target.x - 3, target.y - 2)
        await page.mouse.click(target.x, target.y)
        if (random() < 0.05 && !/^Go (back|forward)/.test(target.name)) { trace.push('  twice'); await page.waitForTimeout(110); await page.mouse.click(target.x, target.y, { clickCount: 2 }) }
      }],
      [16, async () => {
        const key = pick(keys)
        trace.push('key ' + key)
        for (let i = random() < 0.15 ? 6 : 1; i--;) await page.keyboard.press(key)
      }],
      [8, async () => {
        const bar = (await targets(page)).find(one => one.name.includes('progress-bar') || /^Seek/.test(one.name))
        if (!bar) return
        const x = bar.left + bar.width * random()
        trace.push(`seek to ${Math.round((x - bar.left) / bar.width * 100)}%`)
        await page.mouse.move(x, bar.y)
        await page.mouse.down()
        if (random() < 0.4) await page.mouse.move(bar.left + bar.width * random(), bar.y, { steps: 4 })
        await page.mouse.up()
      }],
      [10, async () => {
        const ms = 200 + random() * 2500
        trace.push(`wait ${Math.round(ms)}`)
        await page.waitForTimeout(ms)
      }],
      [4, async () => {
        const [x, y] = [random(), random()].map((one, i) => one * (i ? 700 : phone ? 380 : 1200))
        trace.push(`mouse ${Math.round(x)},${Math.round(y)}`)
        await page.mouse.move(x, y, { steps: 3 })
        if (random() < 0.3) await page.mouse.wheel(0, random() * 600 - 200)
      }],
      [3, async () => {
        const some = Array.from({ length: 1 + Math.floor(random() * 4) }, () => pick(films))
        trace.push('open files ' + some)
        await page.locator('input[type=file]').first().setInputFiles([...new Set(some)].map(file))
      }],
      [3, async () => {
        const cards = (await targets(page)).filter(one => one.kind !== 'video')
        if (!cards.length) return
        const { x, y, name } = pick(cards)
        trace.push(`right click "${name}"`)
        await page.mouse.click(x, y, { button: 'right' })
      }],
      [3, async () => {
        const inputs = (await targets(page)).filter(one => one.kind === 'input' || one.kind === 'textarea')
        if (!inputs.length) return
        const { x, y, name } = pick(inputs)
        const text = pick(['', 'a', 'show', '  ', 'x'.repeat(90), '-3', '1.5', '日本語', url + 'test-video.mkv', url + 'song.webm', url + 'nothing.mp4', '"<b>&'])
        trace.push(`type "${text.slice(0, 40)}" into "${name}"`)
        await page.mouse.click(x, y)
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
        await page.keyboard.insertText(text)
        if (random() < 0.6) await page.keyboard.press('Enter')
      }],
      [3, async () => {
        const back = random() < 0.7
        trace.push(back ? 'back' : 'forward')
        await (back ? page.goBack({ timeout: 4000 }) : page.goForward({ timeout: 4000 })).catch(() => {})
        await page.waitForTimeout(300)
        if (!(await page.evaluate(() => location.href).catch(() => '')).startsWith(url)) { trace.push('(away, so opened again)'); await open(page) }
      }],
      [2, async () => {
        trace.push('reload')
        await page.reload()
        await page.locator('.player-app').waitFor({ timeout: 20_000 })
      }],
      [2, async () => {
        const size = pick([[390, 780], [1280, 800], [820, 400], [1920, 1080], [320, 560]])
        trace.push('size ' + size)
        await page.setViewportSize({ width: size[0], height: size[1] })
      }],
      [2, async () => {
        const name = pick(films)
        const target = pick(['.queue', '.browser', '.stage', 'body'])
        trace.push(`drop ${name} on ${target}`)
        await page.evaluate(async ([name, target]) => {
          const transfer = new DataTransfer()
          transfer.items.add(new File([await (await fetch('/' + name)).blob()], name))
          const element = document.querySelector(target) ?? document.body
          for (const type of ['dragenter', 'dragover', 'drop']) element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }))
        }, [name, target])
      }],
      [2, async () => {
        trace.push('paste a link')
        await page.evaluate(address => {
          const clipboardData = new DataTransfer()
          clipboardData.setData('text', address)
          document.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }))
        }, url + pick(['test-video.mkv', 'test-video.mp4', 'song.webm', 'stream/index.m3u8', 'nothing.mp4', 'player.webmanifest']))
      }],
      [1, async () => {
        const ms = 500 + random() * 2500
        trace.push(`offline for ${Math.round(ms)}`)
        await context.setOffline(true)
        await page.waitForTimeout(ms)
        await context.setOffline(false)
      }],
      [1, async () => {
        trace.push('another tab')
        mine++
        const other = await context.newPage()
        watch(other)
        await open(other)
        for (let i = 0; i < 5; i++) {
          const list = await targets(other)
          if (!list.length) continue
          const target = pick(list)
          trace.push(`  there: click "${target.name}"`)
          await other.mouse.click(target.x, target.y)
          await other.waitForTimeout(200)
        }
        await other.close()
      }],
    ]
    const total = actions.reduce((sum, [weight]) => sum + weight, 0)

    const settle = async () => {
      let last
      const seen = []
      for (let i = 0; i < 16; i++) {
        last = await look(page)
        seen.push(last)
        if (i) await page.waitForTimeout(0)
        const [one] = last.media
        const before = seen[0].media[0]
        const moves = !one || one.paused || one.ended || last.alerts.length || (before && one.time !== before.time && i > 1)
        if (moves && !last.spinner && !last.notes.some(note => /^(Opening|Scanning)/.test(note))) return
        await page.waitForTimeout(600)
      }
      const [one] = last.media
      if (seen.every(({ spinner }) => spinner)) await report('a spinner that stays', JSON.stringify(last), page)
      else if (one && !one.paused && !one.ended && seen.every(({ media }) => media[0]?.time === one.time)) await report('stands still', JSON.stringify(last), page)
      else if (last.notes.some(note => /^(Opening|Scanning)/.test(note))) await report('a notice that stays', JSON.stringify(last), page)
    }

    for (step = 0; step < steps; step++) {
      let at = random() * total
      const [, act] = actions.find(([weight]) => (at -= weight) <= 0) ?? actions[0]
      await act().catch(async error => {
        if (/Target (page|closed)|has been closed|crashed/.test(error.message)) throw error
        trace.push('  (' + error.message.split('\n')[0].slice(0, 90) + ')')
      })
      await page.waitForTimeout(random() * 120)
      const state = await look(page).catch(() => undefined)
      if (!state) continue
      if (!state.app || state.text < 20 && !state.media.length) await report('an empty page', JSON.stringify(state), page)
      if (state.media.filter(({ paused, ended }) => !paused && !ended).length > 1) await report('two films at once', JSON.stringify(state.media), page)
      if (state.dialogs > 1) await report('two dialogs', state.dialogs, page)
      if (state.wide > 1) await report('wider than the window', state.wide + ' at ' + JSON.stringify(page.viewportSize()), page)
      for (const alert of state.alerts) if (state.media.length && !/nothing|webmanifest|damaged|cut-off/.test(state.title) && !/^Enter an HTTP/.test(alert)) await report('an alert', state.title + ': ' + alert, page)
      if (step % 20 === 19) await settle()
    }

    // nothing is left of a closed player
    trace.push('close all')
    if (await page.evaluate(() => { const own = window.documentPictureInPicture?.window; own?.close(); return !!own })) trace.push('(out of its window)')
    await page.waitForTimeout(500)
    for (let i = 0; i < 8; i++) {
      if (!(await look(page)).media.length) break
      await page.keyboard.press('Escape')
      const button = page.getByRole('button', { name: /^(Close player|Close|Stop)$/ }).first()
      if (await button.isVisible().catch(() => false)) await button.click({ timeout: 2000 }).catch(() => {})
      await page.waitForTimeout(400)
    }
    await page.waitForTimeout(3500)
    const end = await page.evaluate(() => ({
      media: document.querySelectorAll('video, audio').length, contexts: window.contexts.map(one => one.state).filter(one => one !== 'closed'),
      notes: window.contexts.filter(one => one.state !== 'closed').map(one => [one.state, ...(one.notes ?? []).slice(-12), one.routed ? one.routed.localName + (one.routed.isConnected ? ' in the page' : ' out of it') : 'routes nothing'].join(', ')),
    }))
    if (!end.media) {
      if (baseline() - before > 1) await page.waitForTimeout(8000)
      const left = baseline() - before
      if (left > 1) await report('workers left behind', `${left}: ${page.workers().map(one => one.url().split('/').pop().slice(0, 50))}`)
      if (end.contexts.filter(one => one === 'running').length || end.contexts.length > 1) await report('sound left behind', JSON.stringify(end.notes))
    } else trace.push('(the player stays open)')

    // the library is what it was after a reload
    const names = () => page.evaluate(async () => {
      try {
        const kept = await (await (await (await navigator.storage.getDirectory()).getFileHandle('library-v1.json')).getFile()).text()
        const library = JSON.parse(kept)
        return JSON.stringify(Object.fromEntries(Object.entries(library).map(([key, value]) => [key, Array.isArray(value) ? value.length : typeof value])))
      } catch (error) { return String(error) }
    })
    const kept = await names()
    await page.reload()
    await page.locator('.player-app').waitFor({ timeout: 20_000 })
    await page.waitForTimeout(1500)
    const after = await names()
    if (kept !== after) await report('another library after a reload', kept + ' then ' + after)
  } catch (error) {
    await report('the walk broke off', error.message.slice(0, 300), page)
  } finally {
    await context.close().catch(() => {})
  }
}

// Nothing but this computer can be reached. Not by context.route, which turns the browser's cache off, so that a film opened while offline fails.
const options = gecko
  ? {
    headless: true,
    firefoxUserPrefs: {
      'media.volume_scale': '0.0', 'media.autoplay.default': 0, 'network.proxy.type': 1, 'network.proxy.ssl': '127.0.0.1', 'network.proxy.ssl_port': 9,
      'network.proxy.http': '127.0.0.1', 'network.proxy.http_port': 9, 'network.proxy.no_proxies_on': '127.0.0.1, localhost',
    },
  }
  : {
    headless: true, chromiumSandbox: true, executablePath: process.env.CHROME || undefined, channel: process.env.CHROME ? undefined : process.env.CHANNEL,
    args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'],
  }
const end = Date.now() + Number(seconds) * 1000
let seed = Number(first)
while (Date.now() < end) {
  const browser = await (gecko ? firefox : chromium).launch(options)
  for (let i = 0; i < 6 && Date.now() < end; i++, seed++) {
    const start = Date.now()
    await walk(browser, seed)
    console.log(`seed ${seed}: ${((Date.now() - start) / 1000).toFixed(0)} s`)
    if (process.env.ONLY) { await browser.close(); process.exit() }
  }
  await browser.close()
}
console.log('\nALL ' + [...told].sort((a, b) => b[1] - a[1]).map(([key, count]) => `${count} x ${key}`).join('\n    '))
console.log('\nUSED ' + [...used].sort((a, b) => b[1] - a[1]).slice(0, 250).map(([name, count]) => `${count} ${name}`).join(' · '))
