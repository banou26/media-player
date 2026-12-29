import type { Page } from 'playwright'

import { expect, it } from 'vite-plus/test'

import { click, fixture, playing, withNewPage } from './app.fixture'

const entry = /\/assets\/index-[\w-]+\.js(?:\?.*)?$/
const styles = /\/assets\/index-[\w-]+\.css(?:\?.*)?$/
const fallback = { contentType: 'text/html', body: '<!doctype html><title>Previous version</title>' }

const atStartup = (check: (page: Page) => Promise<void>) => withNewPage(async page => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await check(page)
  // WebKit reports the deliberately mismatched entry as a page error.
  const mismatch = /^'text\/html' is not a valid JavaScript MIME type for module script '[^']+\/assets\/index-[\w-]+\.js'\.$/
  expect(errors.filter(error => !mismatch.test(error))).toEqual([])
})

it('recovers the library when a new entry script briefly returns the old page', () => atStartup(async page => {
  await page.goto('/?anime=0#watch')
  await click(page, 'Favorites', 'nav')
  const original = page.url()
  const scripts: string[] = []
  await page.route(entry, route => {
    scripts.push(route.request().url())
    return scripts.length === 1 ? route.fulfill(fallback) : route.continue()
  })
  await page.reload()
  await page.getByRole('heading', { name: 'Favorites', exact: true }).waitFor({ timeout: 6_000 })
  expect(scripts).toHaveLength(2)
  expect(scripts[1]).toBe(scripts[0])
  expect(page.url()).toBe(original)
  expect(await page.locator('.player-app').count()).toBe(1)
  await expect.poll(() => page.evaluate(() => history.state?.playerRetry)).toBeUndefined()
  await page.locator('input[type=file]').first().setInputFiles(fixture('test-video.mp4'))
  await playing(page)
  expect(scripts).toHaveLength(2)
}))

it('stops retrying a missing entry and lets the viewer reload when it is back', () => atStartup(async page => {
  let requests = 0
  await page.route(entry, route => {
    requests++
    return route.fulfill(fallback)
  })
  await page.goto('/')
  const reload = page.getByRole('button', { name: 'Reload', exact: true })
  await reload.waitFor({ timeout: 6_000 })
  expect(requests).toBe(2)
  await page.unroute(entry)
  await reload.click()
  await page.locator('.player-app').waitFor()
  expect(await reload.count()).toBe(0)
}))

it('recovers a missing stylesheet without restarting the app', () => atStartup(async page => {
  let requests = 0
  await page.route(styles, route =>
    ++requests === 1 ? route.fulfill(fallback) : route.continue())
  let navigations = 0
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
  })
  await page.goto('/')
  const app = page.locator('.player-app')
  await app.waitFor()
  await expect.poll(() => app.evaluate(el => getComputedStyle(el).display), { timeout: 6_000 }).toBe('grid')
  expect(navigations).toBe(1)
  expect(requests).toBe(2)
}))

it.each(['offline', 'unable to mark the retry'])('leaves reload to the viewer if %s', reason => atStartup(async page => {
  let requests = 0
  await page.addInitScript(reason => {
    if (reason === 'offline') Object.defineProperty(navigator, 'onLine', { value: false })
    else history.replaceState = () => { throw new DOMException('History unavailable') }
  }, reason)
  await page.route(entry, route => {
    requests++
    return route.abort('internetdisconnected')
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Reload', exact: true }).waitFor({ timeout: 6_000 })
  expect(requests).toBe(1)
}))

it('loads the entry and styles once on a healthy visit', () => atStartup(async page => {
  const requests = { entry: 0, styles: 0 }
  page.on('request', request => {
    if (entry.test(request.url())) requests.entry++
    if (styles.test(request.url())) requests.styles++
  })
  await page.goto('/')
  await page.locator('.player-app').waitFor()
  await page.locator('input[type=file]').first().setInputFiles(fixture('test-video.mp4'))
  await playing(page)
  await page.waitForFunction(() => document.querySelector('video')!.currentTime > 1.2)
  expect(requests).toEqual({ entry: 1, styles: 1 })
}))
