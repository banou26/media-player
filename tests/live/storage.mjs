import { quiet, silence } from './mute.mjs'
// The site with a profile on disk, as a person has it: does it open, and is the library kept?
// ADDRESS=<url> node tests/live/storage.mjs [webkit|chromium|firefox]
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const engines = createRequire(join(process.cwd(), 'package.json'))('playwright')
const [, , name = 'webkit', address = process.env.ADDRESS] = process.argv
const profile = mkdtempSync(join(tmpdir(), 'player-live-'))
const context = await engines[name].launchPersistentContext(profile, {
  // WebKit otherwise shares the same site files across profiles on a Mac.
  ...name === 'webkit' && { env: { ...process.env, CFFIXED_USER_HOME: profile } },
  headless: true, viewport: { width: 1280, height: 800 }, ...quiet(name),
})
const timed = (promise, ms = 8000) => Promise.race([promise, new Promise(done => setTimeout(() => done('TIMEOUT'), ms).unref())])
const short = error => error.message.split('\n')[0]
try {
  await silence(context, name)
  const page = await context.newPage()
  page.on('pageerror', error => console.log('page error', error.message))
  page.on('console', message => { if (message.type() === 'error') console.log('console', message.text().slice(0, 200)) })
  await page.goto(address)
  console.log('app      ', await timed(page.locator('.player-app').waitFor().then(() => 'there', short)))
  console.log('welcome  ', await timed(page.locator('.welcome').waitFor().then(() => 'there', short)))
  console.log('storage  ', JSON.stringify(await timed(page.evaluate(async () => {
    // This is an optional probe. The library can save the playlist in IndexedDB.
    if (typeof navigator.storage?.getDirectory !== 'function') return { directory: 'unavailable' }
    const steps = {}
    const time = async (what, work) => {
      const start = performance.now()
      const answer = await Promise.race([
        work().then(value => value ?? 'ok', error => error.name + ': ' + error.message),
        new Promise(done => setTimeout(() => done('TIMEOUT'), 3000)),
      ])
      steps[what] = [Math.round(performance.now() - start), typeof answer === 'object' ? 'object' : answer]
      return answer
    }
    const folder = await time('directory', () => navigator.storage.getDirectory())
    if (!folder?.getFileHandle) return steps
    const file = await time('file', () => folder.getFileHandle('probe', { create: true }))
    if (!file?.getFile) return steps
    steps.canWrite = typeof file.createWritable === 'function'
    if (!steps.canWrite) return steps
    const stream = await time('createWritable', () => file.createWritable())
    if (!stream?.write) return steps
    await time('write', () => stream.write('hello'))
    await time('close', () => stream.close())
    await time('read', async () => (await file.getFile()).text())
    return steps
  }), 20_000)))
  const press = (what, target) => target.click({ timeout: 5000 }).catch(error => console.log(what, short(error)))
  await press('new playlist', page.locator('nav').getByRole('button', { name: /^(New|Create) playlist$/ }))
  await page.locator('#playlist-name').fill('Weekend', { timeout: 5000 }).catch(error => console.log('name', short(error)))
  await press('create', page.locator('dialog').getByRole('button', { name: 'Create playlist', exact: true }))
  const saved = page.locator('nav').getByText('Weekend', { exact: true }).first()
  await saved.waitFor({ state: 'attached' })
  console.log('heading  ', await page.locator('h1').first().textContent({ timeout: 2000 }).catch(() => 'none'))
  await page.reload()
  await saved.waitFor({ state: 'attached' })
  console.log('reloaded ', JSON.stringify(await page.locator('nav').first().innerText({ timeout: 3000 }).catch(() => 'no nav')))
  console.log('notice   ', JSON.stringify(await page.locator('.notifications').innerText({ timeout: 1000 }).catch(() => '')))
} finally {
  await context.close()
  rmSync(profile, { recursive: true, force: true })
}
