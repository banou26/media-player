import type { Page } from 'playwright'

import { expect, it } from 'vite-plus/test'

import { installPhoneBack } from '../phone-back'
import {
  chooseFolder, click, current, films, fixture, heading, playing, removeFiles, saved, titles, wake, withPage,
  writeFolder,
} from './app.fixture'

/** What has the focus, by its name. */
const focused = (page: Page) => expect.poll(() => page.evaluate(() => {
  const { ariaLabel, textContent, nodeName } = document.activeElement!
  return nodeName === 'BODY' ? '' : ariaLabel ?? textContent
}))
const press = (page: Page, name: string, root = 'body') =>
  page.locator(root).getByRole('button', { name, exact: true }).first().press('Enter')

it('gives the focus back to what opened a dialog, and to its title at the next step', () => withPage(async page => {
  await click(page, 'Settings', 'nav')
  await click(page, 'Storage and privacy', 'dialog')
  await focused(page).toBe('Storage and privacy')
  await page.keyboard.press('Escape')
  await focused(page).toBe('Settings')
  await click(page, 'Add media')
  await click(page, 'Open link', '.menu')
  await click(page, 'Close dialog')
  await focused(page).toBe('Add media')
}))

it('has the keyboard back at its film, on the same button of the next one, and beside an entry that is gone', () => withPage(async page => {
  await chooseFolder(page, 'Shows', films(3))
  await press(page, 'Play Film 2.mp4')
  await playing(page)
  await page.keyboard.press('Escape')
  await focused(page).toBe('Play Film 2.mp4')
  await press(page, 'Close player')
  await focused(page).toBe('Play Film 2.mp4')

  await press(page, 'Play Film 1.mp4')
  await playing(page)
  await press(page, 'Next', '.stage')
  await expect.poll(() => current(page)).toBe('Film 2')
  await focused(page).toBe('Next')
  await page.keyboard.press('Enter')
  await expect.poll(() => current(page)).toBe('Film 3')
  await focused(page).toMatch(/^(Play|Pause)$/)
  await Promise.all([page.context().waitForEvent('page'), press(page, 'Picture in picture')])
  await press(page, 'Exit picture in picture')
  await focused(page).toMatch(/^(Play|Pause)$/)

  await press(page, 'Browse library', '.stage')
  await focused(page).toBe('Play Film 3.mp4')
  await page.keyboard.press('Escape')
  await focused(page).toBe('Browse library')
  await press(page, 'Show queue', '.stage')
  await focused(page).toBe('Play Film 3.mp4')
  await page.keyboard.press('Escape')
  await focused(page).toBe('Show queue')
  await page.keyboard.press('Enter')
  await press(page, 'Queue actions for Film 1.mp4')
  await press(page, 'Remove from queue', '.menu:popover-open')
  await focused(page).toBe('Play Film 2.mp4')
  await page.keyboard.press('Escape')
  await focused(page).toBe('Show queue')
  await press(page, 'Close player')

  await press(page, 'List view')
  await press(page, 'Favorite Film 1.mp4')
  await press(page, 'Favorite Film 3.mp4')
  await press(page, 'Favorites', 'nav')
  await press(page, 'Unfavorite Film 1.mp4')
  await focused(page).toBe('Play Film 3.mp4')
  await page.locator('#library-search').fill('film')
  await press(page, 'Clear search')
  await focused(page).toBe('Search library')
}))

it('stays at its entry in a long queue, however far that is scrolled away', () => withPage(async page => {
  await chooseFolder(page, 'Shows', films(60))
  await click(page, 'Play Film 40.mp4')
  await playing(page)
  await page.evaluate(() => document.querySelector('video')!.pause())
  await page.keyboard.press('q')
  await focused(page).toBe('Play Film 40.mp4')
  const panel = page.locator('.queue-scroll')
  for (const top of [1320, 720, 0, 2400]) {
    await panel.evaluate((node, top) => { node.scrollTop = top }, top)
    await panel.getByRole('button', { name: `Play Film ${top / 60 + 5}.mp4` }).waitFor()
    expect(await panel.evaluate(node => node.scrollTop)).toBe(top)
    await focused(page).toBe('Play Film 40.mp4')
    expect(await page.locator('.queued').count()).toBeLessThan(40)
  }
}))

it('moves for keys only, also where the browser would show it after a touch', () => withPage(async page => {
  // as Safari answers
  await page.evaluate(() => {
    const { matches } = Element.prototype
    Element.prototype.matches = function (this: Element, selector: string) {
      return selector === ':focus-visible' ? this === document.activeElement : matches.call(this, selector)
    } as typeof matches
  })
  await chooseFolder(page, 'Shows', films(2))
  await page.getByRole('button', { name: 'Play Film 1.mp4', exact: true }).tap()
  await playing(page)
  await wake(page)
  await page.getByRole('button', { name: 'Back to library', exact: true }).tap()
  await page.locator('[data-expanded=false]').waitFor()
  await focused(page).toBe('')
}, '', true))

it('takes no notice of a title that the mouse has left', () => withPage(async page => {
  await chooseFolder(page, 'Shows', { 'One/A.mp4': '/test-video.mp4' })
  await press(page, 'One')
  await focused(page).toBe('One')
  const { x, y, width, height } = (await page.locator('.browser').boundingBox())!
  await page.mouse.click(x + width / 2, y + height - 10)
  await focused(page).toBe('')
  // by script, which moves the focus no more than the mouse does in Safari
  await page.getByRole('button', { name: 'List view' }).evaluate(button => (button as HTMLElement).click())
  await page.locator('.browser .rows').waitFor()
}))

it('opens the navigation of a narrow page under the keyboard, and closes it once that moves on', () => withPage(async page => {
  await page.setViewportSize({ width: 640, height: 400 })
  await chooseFolder(page, 'Shows', { 'One/A.mp4': '/test-video.mp4', 'Two/B.mp4': '/test-video.mp4' })
  await press(page, 'One')
  await heading(page, 'One')
  await focused(page).toBe('One')
  const open = page.locator('.sidebar[data-open=true]')
  await press(page, 'Show navigation')
  await focused(page).toBe('Shows')
  await page.keyboard.press('Escape')
  await focused(page).toBe('Show navigation')
  await page.keyboard.press('Enter')
  await page.locator('.nav-bottom').getByRole('button', { name: 'Library shortcuts' }).focus()
  await page.keyboard.press('Tab')
  await open.waitFor({ state: 'detached' })
  await focused(page).toBe('Show navigation')

  const expanded = expect.poll(() => page.getByRole('button', { name: 'Add media' }).getAttribute('aria-expanded'))
  await press(page, 'Add media')
  await focused(page).toBe('Open files')
  await expanded.toBe('true')
  await page.locator('.menu:popover-open').getByRole('button').last().focus()
  await page.keyboard.press('Tab')
  await expanded.toBe('false')
  expect(await page.locator('.menu:popover-open').count()).toBe(0)
}))

it('says of each film what its card shows, and how many a search has found', () => withPage(async page => {
  await chooseFolder(page, 'Shows', { 'A/Film.mp4': '/test-video.mp4', 'B/Film.mp4': '/test-video.mp4', 'Gone.mp4': '/test-video.mp4', 'Seen.mp4': '/test-video.mp4' })
  await click(page, 'Actions for Seen.mp4')
  await click(page, 'Mark as watched')
  await removeFiles(page, 'Shows', ['Gone.mp4'])
  await click(page, 'Refresh folder')
  await page.locator('#library-search').fill('mp4')
  await expect.poll(() => page.locator('.browser [role=status]').textContent()).toBe('4 results')
  const cdp = await page.context().newCDPSession(page)
  const about = async (name: string) => {
    const { root } = await cdp.send('DOM.getDocument')
    const { nodes } = await cdp.send('Accessibility.queryAXTree', { nodeId: root.nodeId, role: 'button', accessibleName: name })
    return nodes.map(({ description }) => String(description?.value)).sort()
  }
  await expect.poll(() => about('Play Film.mp4')).toEqual([expect.stringMatching(/^Shows \/ A · MP4 .*00:05/), expect.stringMatching(/^Shows \/ B · MP4 .*00:05/)])
  expect(await about('Play Seen.mp4')).toEqual([expect.stringContaining('Watched')])
  expect(await about('Play Gone.mp4')).toEqual([expect.stringContaining('Missing')])
  await click(page, 'Play Seen.mp4')
  await playing(page)
  await page.keyboard.press('Escape')
  expect(await page.locator('.browser [aria-current=true]').getAttribute('aria-label')).toBe('Play Seen.mp4')
}))

it('announces that a song cannot be played', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles({ name: 'Broken.mp3', mimeType: '', buffer: Buffer.from('nothing at all') })
  await expect.poll(() => page.locator('.stage [role=alert]').allTextContents()).toEqual(['Could not play this source. Try another file or link.'])
}))

it('has room for larger text in the queue, which Q opens with Caps Lock on too', () => withPage(async page => {
  await page.addStyleTag({ content: 'html { font-size: 20px !important }' })
  await chooseFolder(page, 'Shows', films(6))
  await click(page, 'Add all to queue')
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Q', code: 'KeyQ' })))
  const outside = await page.locator('.queued').evaluateAll(rows => rows.filter(row => {
    const { top, bottom } = row.getBoundingClientRect()
    const art = row.querySelector('.art')!.getBoundingClientRect()
    return art.top < top || art.bottom > bottom
  }).length)
  expect([await page.locator('.queued').count(), outside]).toEqual([6, 0])
}))

it('opens files for Ctrl+O, also on a keyboard without Latin letters', () => withPage(async page => {
  expect(await page.evaluate(() => ['o', 'щ', 'خ', 'p'].map(key => {
    let asked = false
    Object.assign(window, { showOpenFilePicker: () => {
      asked = true
      return Promise.reject(new DOMException('', 'AbortError'))
    } })
    window.dispatchEvent(new KeyboardEvent('keydown', { key, code: key === 'p' ? 'KeyP' : 'KeyO', ctrlKey: true }))
    return asked
  }))).toEqual([true, true, true, false])
}))

it('shows where a long folder name begins, also one written from the right', () => withPage(async page => {
  const folder = 'أفلام العائلة القديمة من البيت الكبير '.repeat(4).trim()
  const begins = (where: string) => page.locator(where).first().evaluate(element => {
    const range = document.createRange()
    range.setStart(element.firstChild!, 0)
    range.setEnd(element.firstChild!, 5)
    const [word, box] = [range, element].map(part => part.getBoundingClientRect())
    return element.scrollWidth > element.clientWidth && word.left >= box.left - 1 && word.right <= box.right + 1
  })
  await chooseFolder(page, folder, { 'One.mp4': '/test-video.mp4', 'Season/Two.mp4': '/test-video.mp4' })
  await click(page, 'Season')
  expect(await begins('.breadcrumbs button')).toBe(true)
  await click(page, 'Play Two.mp4')
  await playing(page)
  await wake(page)
  expect(await begins('.library-return span')).toBe(true)
  await click(page, 'Back to library')
  await click(page, 'Save as playlist')
  await page.locator('#playlist-name').fill('Weekend')
  await click(page, 'Create playlist', 'dialog')
  await click(page, 'Add from library')
  expect(await begins('dialog small')).toBe(true)
}))

it('closes a dialog for a press outside it, but not for one that began in it', () => withPage(async page => {
  await click(page, 'Open link', '.welcome')
  const { x, y } = (await page.locator('#media-url').boundingBox())!
  await page.mouse.move(x + 100, y + 10)
  await page.mouse.down()
  await page.mouse.move(x - 100, y + 10)
  await page.mouse.up()
  expect(await page.locator('dialog').count()).toBe(1)
  await page.mouse.click(x - 100, y + 10)
  await page.locator('dialog').waitFor({ state: 'detached' })
}))

it('keeps deep folder names and every playback action in view on a touch screen', () => withPage(async page => {
  await page.setViewportSize({ width: 360, height: 740 })
  await chooseFolder(page, 'Shows', { 'Series A/Season 1/Short.mp4': '/test-video.mp4' })
  await click(page, 'Series A')
  await click(page, 'Season 1')
  await page.getByRole('button', { name: 'Play Short.mp4' }).waitFor()
  const titleFits = await page.locator('.breadcrumbs h1').evaluate(node => {
    const title = node.getBoundingClientRect()
    return title.right <= node.parentElement!.getBoundingClientRect().right && node.scrollWidth <= node.clientWidth
  })
  const rows = await page.locator('.collection-actions > button').evaluateAll(
    buttons => new Set(buttons.filter(b => b.clientWidth).map(b => Math.round(b.getBoundingClientRect().y))).size,
  )
  await page.locator('input[type=file]').setInputFiles(['chapters.mkv', 'normalizer-aac.mp4', 'test-video.mp4'].map(fixture))
  await playing(page)
  await wake(page)
  await click(page, 'Next')
  await page.waitForFunction(() => document.querySelector('video')!.duration > 30)
  for (const width of [320, 360, 390, 480, 500, 768]) {
    await page.setViewportSize({ width, height: 740 })
    const actions = await page.locator('.control-bar .actions button').evaluateAll(buttons =>
      buttons.filter(b => b.clientWidth).map(b => ({ end: b.getBoundingClientRect().right, name: b.className })))
    expect(actions.some(action => action.name.includes('full-screen'))).toBe(true)
    expect(actions.filter(action => action.end > width), 'off-screen actions at ' + width).toEqual([])
  }
  expect(titleFits).toBe(true)
  expect(rows).toBe(1)
}, '', true))

it('fits a touch screen: whole pictures in the list view, whole notices, and no words for a mouse or a keyboard', () => withPage(async page => {
  await page.setViewportSize({ width: 402, height: 714 })
  await click(page, 'Show navigation')
  for (const words of ['.welcome p', '.search kbd', '[aria-label="Library shortcuts"]']) {
    expect(await page.locator(words).isVisible(), words).toBe(false)
  }
  await click(page, 'Close sidebar')
  await chooseFolder(page, 'Shows', films(1))
  await click(page, 'List view')
  const [picture, box] = await Promise.all(['.art', '.select-item'].map(part => page.locator('.media-item ' + part).boundingBox()))
  expect(box!.x + box!.width).toBeLessThanOrEqual(picture!.x)
  await page.route('**/gone.mp4', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await click(page, 'Add media')
  await click(page, 'Open link', '.menu')
  await page.fill('#media-url', new URL('/gone.mp4', page.url()).href)
  await click(page, 'Open', 'dialog')
  const notice = page.locator('.notifications').getByText('Could not open the link.')
  await notice.waitFor()
  expect(await notice.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0)
}, '', true))

it('closes the queue and the navigation over a phone\'s page with Back, and nothing else', () => withPage(async page => {
  await page.setViewportSize({ width: 360, height: 740 })
  await chooseFolder(page, 'Shows', films(2))
  await click(page, 'Play Film 1.mp4')
  await playing(page)
  await wake(page)
  await click(page, 'Show queue')
  const shown = () => page.evaluate(() => [
    !!document.querySelector('.queue'), !!document.querySelector('.sidebar[data-open=true]'), document.querySelector<HTMLElement>('.player-app')!.dataset.expanded,
  ])
  expect(await shown()).toEqual([true, false, 'true'])
  await page.goBack()
  await expect.poll(shown).toEqual([false, false, 'true'])
  await page.goBack()
  await expect.poll(shown).toEqual([false, false, 'false'])
  await click(page, 'Show navigation')
  await page.goBack()
  await expect.poll(shown).toEqual([false, false, 'false'])
  await heading(page, 'Shows')
  await page.goBack()
  await heading(page, 'Home')
}, '', true))

it('closes what is open in the library with Back on a phone, and then leaves the page', () => withPage(async page => {
  await page.evaluate(installPhoneBack)
  const back = async () => { if (!await page.evaluate(() => window.phoneBack())) await page.goBack() }
  const open = () => page.evaluate(() => [
    ...['.player-app[data-expanded=true]', '.queue', '.sidebar[data-open=true]', '.selection'].filter(part => document.querySelector(part)),
    document.querySelector<HTMLInputElement>('#library-search')!.value,
  ])
  await page.setViewportSize({ width: 360, height: 740 })
  await chooseFolder(page, 'Shows', films(2))
  await page.locator('#library-search').fill('Film')
  await click(page, 'Select Film 1.mp4')
  await click(page, 'Show queue', '.toolbar')
  await expect.poll(open).toEqual(['.queue', '.selection', 'Film'])
  await back()
  await expect.poll(open).toEqual(['.selection', 'Film'])
  await back()
  await expect.poll(open).toEqual(['Film'])
  await click(page, 'Play Film 1.mp4')
  await expect.poll(open).toEqual(['.player-app[data-expanded=true]', 'Film'])
  await back()
  await expect.poll(open).toEqual(['Film'])
  await back()
  await expect.poll(open).toEqual([''])
  await click(page, 'Show navigation')
  await back()
  await expect.poll(open).toEqual([''])
  // where the queue is a column
  await page.setViewportSize({ width: 914, height: 411 })
  await click(page, 'Show queue', '.toolbar')
  await back()
  await expect.poll(open).toEqual([''])
  await heading(page, 'Shows')
  await back()
  await heading(page, 'Home')
}, '', true))

it('closes one thing at a time with Escape on a tablet, where the browser takes the key for Back too', () => withPage(async page => {
  const open = () => page.evaluate(() => ['.queue', '.selection'].filter(part => document.querySelector(part)))
  await page.setViewportSize({ width: 1024, height: 700 })
  await chooseFolder(page, 'Shows', films(2))
  await click(page, 'Show queue', '.toolbar')
  await page.locator('#library-search').fill('Film')
  await page.keyboard.press('Escape')
  await expect.poll(() => page.locator('#library-search').inputValue()).toBe('')
  expect(await open()).toEqual(['.queue'])
  await click(page, 'Select Film 1.mp4')
  await page.keyboard.press('Escape')
  await expect.poll(open).toEqual(['.selection'])
}, '', true))

it('shows the number of an episode behind a long name on a phone, wherever the name stands', () => withPage(async page => {
  const name = '[Group] Long Walk to the Blue Mountains - 01 (1080p) [ABCD1234]'
  const number = (place: string) => page.locator(place + ' strong', { hasText: 'Long' }).evaluate(node => {
    const range = document.createRange()
    const at = node.textContent!.indexOf('01')
    range.setStart(node.firstChild!, at)
    range.setEnd(node.firstChild!, at + 2)
    const [inside, whole] = [range, node].map(part => part.getBoundingClientRect())
    return inside.right <= whole.right && inside.bottom <= whole.bottom
  })
  await page.setViewportSize({ width: 411, height: 840 })
  await chooseFolder(page, 'Shows', { [name + '.mp4']: '/test-video.mp4', 'Short.mp4': '/test-video.mp4' })
  for (const width of [411, 360]) {
    await page.setViewportSize({ width, height: 840 })
    await click(page, 'Grid view')
    expect(await number('.tiles'), 'on a card at ' + width).toBe(true)
    const [short, buttons] = await page.locator('.tiles .media-item', { hasText: 'Short' }).locator('strong, .item-actions button:not(.like) svg')
      .evaluateAll(parts => parts.map(part => part.getBoundingClientRect()).map(({ top, bottom }) => (top + bottom) / 2))
    expect(Math.abs(buttons - short), 'from a short name to its buttons at ' + width).toBeLessThan(10)
    await click(page, 'List view')
    expect(await number('.rows'), 'in the list at ' + width).toBe(true)
    await click(page, 'Play ' + name + '.mp4')
    expect(await number('.player-head'), 'over the film at ' + width).toBe(true)
    await page.goBack()
    await click(page, 'Show queue', '.toolbar')
    expect(await number('.queued'), 'in the queue at ' + width).toBe(true)
    await click(page, 'Close queue')
  }
}, '', true))

it('has the buttons of Open link above the keyboard of a phone', () => withPage(async page => {
  await page.setViewportSize({ width: 411, height: 840 })
  await click(page, 'Open link', '.welcome')
  for (const part of ['[type=checkbox]', '[type=submit]']) {
    const { y, height } = (await page.locator('dialog ' + part).boundingBox())!
    // what the keyboard of Chrome 149 on Android leaves
    expect(y + height, part).toBeLessThan(407)
  }
}, '', true))

it('has the film and its subtitle end above the line of a phone on its side, but for full screen', () => withPage(async page => {
  await page.setViewportSize({ width: 914, height: 411 })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 24 } })
  await page.locator('input[type=file]').setInputFiles(fixture('test-video.mkv'))
  await playing(page)
  const ends = () => page.locator('.media-player-stage > div > :is(.video, .subtitles)').evaluateAll(parts => parts.map(part => innerHeight - part.getBoundingClientRect().bottom))
  expect(await ends()).toEqual([24, 24])
  await wake(page)
  await click(page, 'Full screen')
  await expect.poll(ends).toEqual([0, 0])
}, '', true))

it('keeps clear of the notch of a phone on its side, and has text that no phone zooms in on', () => withPage(async page => {
  await page.setViewportSize({ width: 844, height: 390 })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: 47, right: 47 } })
  await chooseFolder(page, 'Shows', films(2))
  await click(page, 'List view')
  const hidden = (root: string) => page.locator(root).getByRole('button').evaluateAll(buttons => buttons.filter(button => {
    const { left, right, width } = button.getBoundingClientRect()
    return width && (left < 47 || right > innerWidth - 47)
  }).map(button => button.getAttribute('aria-label') ?? button.textContent))
  expect(await hidden('.library')).toEqual([])
  await click(page, 'Show navigation')
  expect(await hidden('.sidebar')).toEqual([])
  await click(page, 'Close sidebar')
  await click(page, 'Play Film 1.mp4')
  await playing(page)
  await page.keyboard.press('Escape')
  expect(await hidden('.stage')).toEqual([])
  await click(page, 'Show queue', '.toolbar')
  expect(await hidden('.queue')).toEqual([])
  await click(page, 'Close queue')

  const size = (selector: string) => page.locator(selector).first().evaluate(field => parseFloat(getComputedStyle(field).fontSize))
  expect(await size('#library-search')).toBeGreaterThanOrEqual(16)
  await click(page, 'Add media')
  await click(page, 'Open link', '.menu')
  expect(await size('#media-url')).toBeGreaterThanOrEqual(16)
}, '', true))

it('names the player\'s keys on a touch screen only once one is pressed', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles(fixture('test-video.mp4'))
  await playing(page)
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
  await wake(page)
  await page.locator('.control-bar button.settings').click()
  await page.locator('.popover').getByText('Playback speed').waitFor()
  expect(await page.locator('.popover').getByText('Keyboard shortcuts').isVisible()).toBe(false)
  await page.keyboard.press('?')
  await page.locator('.popover').getByText('Play or pause').waitFor()
}, '', true))

it('gives a saved moment buttons that a finger can hit', () => withPage(async page => {
  await page.locator('input[type=file]').setInputFiles(fixture('test-video.mp4'))
  await playing(page)
  await wake(page)
  await page.locator('.control-bar button.settings').click()
  await page.locator('.popover > div').getByText('Chapters').click()
  await page.locator('.popover').getByText('Save this moment').click()
  for (const name of ['Rename', 'Remove']) {
    const { width, height } = (await page.locator('.popover').getByRole('button', { name, exact: true }).boundingBox())!
    expect(Math.min(width, height), name).toBeGreaterThanOrEqual(44)
  }
}, '', true))

it('goes back through the player and the pages with the browser, and keeps the page on reload', () => withPage(async page => {
  const expanded = (state: boolean) => page.locator('.player-app[data-expanded=' + state + ']').waitFor()
  await chooseFolder(page, 'Shows', { 'Alpha/Alpha 1.mp4': '/test-video.mp4' })
  await click(page, 'Alpha')
  await click(page, 'Play Alpha 1.mp4')
  await playing(page)
  await page.goBack()
  await expanded(false)
  await heading(page, 'Alpha')
  await page.goForward()
  await expanded(true)
  await wake(page)
  await click(page, 'Back to library')
  await expanded(false)
  // Leaving the player kept a second entry for this page. One press still moves on.
  await page.goBack()
  await heading(page, 'Shows')
  await saved(page, 'Alpha 1.mp4')
  await page.reload()
  await heading(page, 'Shows')
  await page.goBack()
  await heading(page, 'Home')
  await page.goForward()
  await heading(page, 'Shows')
  await click(page, 'Go back')
  await heading(page, 'Home')
  expect(await page.getByRole('button', { name: 'Go back' }).isDisabled()).toBe(true)
  await page.goBack()
  expect(page.url()).toBe('about:blank')
}))

it('returns to where a long folder was left, and shows a folder added while the player is open', () => withPage(async page => {
  const scrolled = () => page.locator('.browser').evaluate(node => node.scrollTop)
  await chooseFolder(page, 'Shows', Object.fromEntries(Array.from({ length: 60 }, (_, index) => ['Show ' + (index + 1) + '/1.mp4', '/test-video.mp4'])))
  await page.getByRole('button', { name: 'Show 55', exact: true }).scrollIntoViewIfNeeded()
  const left = await scrolled()
  expect(left).toBeGreaterThan(100)
  await click(page, 'Show 55')
  await heading(page, 'Show 55')
  expect(await scrolled()).toBe(0)
  await page.goBack()
  await heading(page, 'Shows')
  expect(await scrolled()).toBe(left)
  await click(page, 'Show 55')
  await click(page, 'Play 1.mp4')
  await playing(page)
  await writeFolder(page, 'More', { 'Other.mp4': '/test-video.mp4' })
  await page.evaluate(async () => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('More')
    Object.assign(window, { showDirectoryPicker: () => Promise.resolve(root) })
  })
  await page.keyboard.press('ControlOrMeta+Shift+O')
  await heading(page, 'More')
  await page.locator('.player-app[data-expanded=false] .mini').waitFor()
}))

it('selects a range with Shift, plays it in the order shown, and moves by row and column with the arrow keys', () => withPage(async page => {
  await chooseFolder(page, 'Season', Object.fromEntries(Array.from({ length: 7 }, (_, index) => [index + 1 + '.mp4', '/test-video.mp4'])))
  const links = page.locator('.browser .media-link')
  await links.nth(4).click({ modifiers: ['Shift'] })
  await links.nth(2).click({ modifiers: ['Shift'] })
  expect(await page.locator('.selection strong').innerText()).toBe('3 selected')
  await click(page, 'Cancel selection')
  const columns = await links.evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().top === nodes[0].getBoundingClientRect().top).length)
  const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).title)
  await page.keyboard.press('/')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowRight')
  expect(await focused()).toBe('2.mp4')
  await page.keyboard.press('ArrowDown')
  expect(await focused()).toBe(2 + columns + '.mp4')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  expect(await focused()).toBe('1.mp4')
  await links.nth(4).click({ modifiers: ['Shift'] })
  await links.nth(2).click({ modifiers: ['Shift'] })
  await click(page, 'Play selection')
  await playing(page)
  await wake(page)
  await click(page, 'Show queue')
  expect(await titles(page, '.queue')).toEqual(['3', '4', '5'])
}))
