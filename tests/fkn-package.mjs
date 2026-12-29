import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'

import { chromium } from 'playwright'

/** Which of the two the browser takes, the bundler names after its content. */
const wasm = /\/libav(-jspi)?-[\w-]+\.wasm$/
const launch = () => chromium.launch({
  headless: true,
  executablePath: process.env.MEDIA_PLAYER_CHROME,
  chromiumSandbox: true,
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
})

// FKN's policy for a package that names no site of its own (sandbox/src/shared/network.ts in fkn-client)
const POLICY = "default-src 'self' data: blob:; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; "
  + "worker-src 'self'; frame-src 'self' https://fkn.app; form-action 'self'; object-src 'none'; base-uri 'self'"

const osra = path => ({ type: 'text/javascript', body: readFileSync('node_modules/osra/build/' + path.split('osra/')[1]) })

/** An app that mounts the widget, doing by hand what `packages.mount` does once FKN has allowed it. */
const hostPage = (app, protocol) => `<!doctype html><script type="module">
  import { expose, transfer } from '/osra/index.js'
  const film = await (await fetch('/film.mkv')).arrayBuffer()
  Object.assign(window, { reads: 0, keys: [], told: [] })
  const frame = Object.assign(document.createElement('iframe'), { width: 960, height: 540, allow: 'autoplay; fullscreen', src: '${app}' })
  const ready = new Promise(resolve => addEventListener('message', ({ source, data }) => {
    if (source === frame.contentWindow && data?.type === 'fkn-packages-ready') resolve()
  }))
  document.body.append(frame)
  await ready
  const { port1, port2 } = new MessageChannel()
  frame.contentWindow.postMessage({ type: 'fkn-packages-port', from: location.origin, protocol: '${protocol}', uri: 'npm:@banou/media-player', name: '', version: '' }, '*', [port2])
  const player = await expose({
    call: async (video, path, [offset, size]) => {
      if (path !== 'read') return void window.told.push(path)
      window.reads++
      return transfer(film.slice(offset, offset + size))
    },
    key: ({ key }) => { window.keys.push(key) },
  }, { transport: port1, key: 'fkn-packages-connection' })
  await player.show(1, [['read', undefined, ['read']], ['size', film.byteLength, []], ['title', 'From the app', []], ['autoplay', true, []],
    ['onPlaybackError', undefined, ['onPlaybackError']]])
</script>`

/** A real server, since a browser asks for an audio worklet where Playwright cannot answer. */
const serve = async (name, answer) => {
  const server = createServer(async ({ url }, response) => {
    const { status = 200, type, body, headers } = await answer(decodeURIComponent(new URL(url, 'http://localhost').pathname.slice(1))) ?? { status: 404 }
    response.writeHead(status, { ...type && { 'content-type': type }, ...headers }).end(body)
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  return { origin: `http://${name}:${server.address().port}/`, close: () => server.close() }
}

/** The widget as FKN runs it: its own origin and policy, no HTML of ours, and a film only the app around it can read. */
export const playWidget = async (root, { entry, protocol }, contents) => {
  const missing = []
  let decoder = Promise.withResolvers()
  const app = await serve('127.0.0.1', async path => {
    if (!path) return { type: 'text/html', headers: { 'content-security-policy': POLICY }, body: `<!doctype html><body><script type="module" src="/${entry}"></script>` }
    if (wasm.test(path) && !await decoder.promise) return
    if (Object.hasOwn(contents.files, path)) return { type: contents.types[path], body: readFileSync(join(root, path)) }
    missing.push(path)
  })
  const host = await serve('localhost', path => {
    if (!path) return { type: 'text/html', body: hostPage(app.origin, protocol) }
    if (path === 'film.mkv') return { type: 'video/x-matroska', body: readFileSync('public/test-video.mkv') }
    if (path.startsWith('osra/')) return osra(path)
  })
  const browser = await launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 600 } })
    page.setDefaultTimeout(20_000)
    const failures = []
    page.on('pageerror', error => failures.push(error.message))
    page.on('console', message => { if (/Content Security Policy|unavailable/.test(message.text())) failures.push(message.text()) })
    await page.route('https://fkn.app/api', route => route.fulfill({ contentType: 'text/html', body: readFileSync('tests/fkn-account.html') }))
    await page.route('https://fkn.app/osra/**', route => {
      const { type, body } = osra(route.request().url())
      return route.fulfill({ contentType: type, body })
    })
    await page.goto(host.origin)
    await page.waitForFunction(() => document.querySelector('iframe'))
    const frame = await (await page.locator('iframe').elementHandle()).contentFrame()
    // the decoder is most of the wait, and the viewer sees the player through it
    await frame.getByText('From the app', { exact: true }).waitFor()
    decoder.resolve(true)
    await frame.waitForFunction(() => document.querySelector('video')?.currentTime > 0 && document.querySelector('video').videoWidth > 0)
    assert.ok(await page.evaluate(() => window.reads) > 0)
    assert.equal(await frame.locator('.library').count(), 0)
    await page.mouse.move(400, 300)
    await frame.locator('button.settings').click()
    await frame.waitForFunction(() => JSON.parse(localStorage.getItem('player-settings') ?? '{}').account?.values.subtitleSize === 1.5)
    await frame.getByRole('switch', { name: 'Normalize volume' }).click()
    const fkn = page.frames().find(item => item.url().startsWith('https://fkn.app/'))
    // by the clock, since FKN's frame is out of view and gets no animation frames
    await fkn.waitForFunction(() => JSON.parse(window.file).values.normalizeVolume === false, undefined, { polling: 100 })
    assert.deepEqual(await fkn.evaluate(() => JSON.parse(window.file)), { file: 'theirs', values: { subtitleSize: 1.5, normalizeVolume: false } })
    await frame.locator('.layer-open').click()
    const rate = frame.getByRole('combobox', { name: 'Frame rate' })
    const blur = frame.getByRole('combobox', { name: 'Motion blur' })
    assert.deepEqual([await rate.inputValue(), await blur.inputValue()], ['60', 'off'])
    await rate.selectOption('48')
    await blur.selectOption('sphinx30')
    await fkn.waitForFunction(() => JSON.parse(window.file).values.cadence?.motionBlur === 'sphinx30', undefined, { polling: 100 })
    assert.deepEqual(await fkn.evaluate(() => JSON.parse(window.file).values.cadence), {
      preset: 'auto', checks: {}, pictureRate: 48, motionBlur: 'sphinx30',
    })
    await frame.locator('.layer-settings .back').click()
    assert.equal(await frame.getByRole('switch', { name: 'Cadence', exact: true }).getAttribute('aria-checked'), 'false')
    // the first closes the menu, the second is of no use to the player
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => window.keys.length)
    assert.deepEqual(await page.evaluate(() => window.keys), ['Escape'])
    assert.deepEqual([missing, failures], [[], []])

    // without a decoder the app hears of it, rather than leave the viewer a black frame
    decoder = Promise.withResolvers()
    decoder.resolve(false)
    await page.goto(host.origin)
    await page.waitForFunction(() => window.told.length)
    assert.deepEqual(await page.evaluate(() => window.told), ['onPlaybackError'])
  } finally {
    await browser.close()
    app.close()
    host.close()
  }
}

/** Exercise npm main inside FKN's cross-origin app frame without using the website HTML or its public folder. */
export const playPackage = async (root, entry, contents) => {
  const browser = await launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
    page.setDefaultTimeout(20_000)
    const requests = new Set()
    const decoderReads = []
    const failures = []
    page.on('pageerror', error => failures.push(error.message))
    const host = 'https://host.test/'
    const app = 'https://player.test/'
    await page.route('**/*', async route => {
      const request = route.request()
      const url = request.url()
      if (url === host) {
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><iframe width="1160" height="760" src="${app}" allow="autoplay; fullscreen"
            sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads"></iframe>`,
        })
      }
      if (url === app) {
        return route.fulfill({ contentType: 'text/html', body: `<!doctype html><body><script type="module" src="/${entry}"></script>` })
      }
      if (url.startsWith('https://fkn.app/')) return route.fulfill({ contentType: 'text/html', body: '' })
      const path = decodeURIComponent(new URL(url).pathname.slice(1))
      if (!url.startsWith(app) || !Object.hasOwn(contents.files, path)) {
        failures.push(url)
        return route.abort()
      }
      requests.add(path)
      if (wasm.test(path)) {
        // In the WebKit FKN frame the page can read the signed file while libav's worker gets a 404.
        const referrer = await request.headerValue('referer')
        decoderReads.push(referrer)
        if (referrer !== app) return route.fulfill({ status: 404, body: '' })
        // The one made ahead, then the one for the chosen file. Neither may stop another attempt.
        if (decoderReads.length <= 2) return route.fulfill({ status: 503, body: '' })
      }
      return route.fulfill({ contentType: contents.types[path], body: readFileSync(join(root, path)) })
    })
    await page.goto(host)
    const frame = page.frames().find(item => item.url() === app)
    assert.ok(frame)
    await frame.locator('.welcome').waitFor()
    await frame.waitForFunction(() => getComputedStyle(document.querySelector('.player-app')).display === 'grid')
    const button = name => frame.getByRole('button', { name, exact: true })
    assert.deepEqual(decoderReads, [])
    const decoderRead = () => page.waitForResponse(response => wasm.test(response.url()))
    const ahead = decoderRead()
    const [first] = await Promise.all([page.waitForEvent('filechooser'), button('Open files').click()])
    assert.equal((await ahead).status(), 503, 'the page should request the decoder while a file is being chosen')
    // Until the page has seen that failure, the chosen file would share it instead of asking again.
    await frame.evaluate(() => new Promise(resolve => setTimeout(resolve, 250)))
    const opening = decoderRead()
    await first.setFiles(resolve('public/normalizer-aac.mp4'))
    assert.equal((await opening).status(), 503, 'the page should request the decoder before starting a worker')
    await frame.locator('.notifications').getByText('Could not load the video decoder. Try again.').waitFor()
    assert.deepEqual(decoderReads, [app, app])
    assert.equal(await frame.locator('dialog[open]').count(), 0)
    await button('Videos').click()
    await button('Play normalizer-aac.mp4').click()
    await frame.waitForFunction(() => document.querySelector('video')?.currentTime > 0)
    await page.mouse.move(250, 170)
    await button('Close player').click()
    await button('Add media').click()
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button('Open files').click()])
    await picker.setFiles([resolve('public/normalizer-aac.mp4'), resolve('public/test-video.mkv')])
    await frame.waitForFunction(() => document.querySelector('video')?.currentTime > 0)
    await page.mouse.move(350, 180)
    await button('Next').click()
    await frame.waitForFunction(() => {
      const video = document.querySelector('video')
      return video?.duration < 10 && video.currentTime > 0 && video.videoWidth > 0
    })
    await page.mouse.move(260, 240)
    await button('Back to library').click()
    await button('Show queue').click()
    assert.equal(await frame.locator('.queued').count(), 2)
    await button('Save queue as playlist').click()
    await frame.locator('#playlist-name').fill('Package check')
    await frame.locator('dialog').getByRole('button', { name: 'Create playlist' }).click()
    await frame.locator('h1').getByText('Package check', { exact: true }).waitFor()
    assert.ok(!requests.has('app/licenses/all.txt'))
    await button('Close queue').click()
    await button('Settings').click()
    await button('Licences').click()
    await frame.locator('dialog summary').filter({ hasText: 'lfa-ponyfill' }).waitFor()
    assert.ok(requests.has('app/licenses/all.txt'))
    assert.deepEqual(decoderReads, [app, app, app])
    assert.ok([...requests].some(path => path.endsWith('.css')))
    assert.deepEqual(failures, [])
  } finally {
    await browser.close()
  }
}
