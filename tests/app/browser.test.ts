import type { Page } from 'playwright'

import { expect, it } from 'vite-plus/test'

import { chooseFolder, click, playing, stored, withPage } from './app.fixture'

const files = (count: number, content: string, name = '') =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [name + (index + 1) + '.mp4', content]))
const cards = (page: Page) => page.locator('.browser .media-item').count()
const heading = (page: Page, name: string) => page.locator('.browser h1', { hasText: name }).waitFor()

it('leaves the library alone while a film covers it, then has it up to date and as it was left', () => withPage(async page => {
  await chooseFolder(page, 'Shows', { ...files(30, 'x'), '15.mp4': '/normalizer-aac.mp4' })
  const browser = page.locator('.browser')
  const menu = page.getByRole('button', { name: 'Actions for 15.mp4', exact: true })
  const toFilm = () => menu.evaluate(node => node.scrollIntoView({ block: 'center' }))
  await toFilm()
  await page.locator('.browser .art img').waitFor()
  await click(page, 'Play 15.mp4')
  await playing(page)
  await page.goBack()
  await click(page, 'Select 14.mp4')
  await click(page, 'Select 15.mp4')
  await toFilm()
  await menu.click()
  const scrolled = () => browser.evaluate(node => node.scrollTop)
  const left = await scrolled()
  expect(left).toBeGreaterThan(50)

  await page.goForward()
  await expect.poll(() => browser.isVisible()).toBe(false)
  await page.evaluate(() => {
    const changes: string[] = []
    Object.assign(window, { changes })
    new MutationObserver(records => changes.push(...records.map(({ target, type }) => type + ' ' + (target as Element).className)))
      .observe(document.querySelector('.library')!, { subtree: true, childList: true, attributes: true, characterData: true })
    document.querySelector('video')!.playbackRate = 8
  })
  await stored(page, 'history').toMatch(/"time":[2-9]\d/)
  expect(await page.evaluate(() => (window as Window & { changes?: string[] }).changes)).toEqual([])

  await page.goBack()
  expect(await page.locator('.browser [data-current=true] .progress').evaluate(node => parseFloat(node.style.width))).toBeGreaterThan(30)
  expect(await scrolled()).toBe(left)
  expect(await page.locator('.selection strong').innerText()).toBe('2 selected')
  expect(await page.locator('.menu:popover-open').getByRole('button', { name: 'Play next' }).isVisible()).toBe(true)
}))

it('shows the first cards of another folder and of a search, and those that were left on the way back', () => withPage(async page => {
  await chooseFolder(page, 'Shows', { ...files(160, 'x'), ...files(160, 'x', 'More/') })
  await expect.poll(() => cards(page)).toBe(72)
  await click(page, 'Show more')
  expect(await cards(page)).toBe(144)
  await click(page, 'More')
  await heading(page, 'More')
  expect(await cards(page)).toBe(72)
  await page.goBack()
  await heading(page, 'Shows')
  expect(await cards(page)).toBe(144)
  await page.locator('#library-search').fill('mp4')
  await heading(page, 'Search')
  expect(await cards(page)).toBe(72)
}))

it('draws what a menu holds only while it is open', () => withPage(async page => {
  await chooseFolder(page, 'Shows', files(2, 'x'))
  const drawn = () => page.locator('.browser .menu button').count()
  await expect.poll(() => cards(page)).toBe(2)
  expect(await drawn()).toBe(0)
  await click(page, 'Actions for 1.mp4')
  expect(await page.locator('.menu:popover-open').getByRole('button', { name: 'Play next' }).isVisible()).toBe(true)
  await page.keyboard.press('Escape')
  await expect.poll(drawn).toBe(0)
}))
