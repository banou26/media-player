import { afterEach, expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'

/** Which track a timing belongs to. */
const added: Element[] = []
afterEach(() => { for (const element of added.splice(0)) element.remove() })

const sized = () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  added.push(container)
  return { container }
}

const click = (root: ParentNode, selector: string, text?: string) => {
  const found = [...root.querySelectorAll<HTMLElement>(selector)].find((element) => !text || element.textContent!.startsWith(text))
  if (!found) throw new Error(`no ${selector} ${text ?? ''}`)
  found.click()
}
const has = (root: ParentNode, selector: string, timeout = 5_000) =>
  expect.poll(() => !!root.querySelector(selector), { timeout }).toBe(true)

const pickTrack = async (root: ParentNode, label: string) => {
  click(root, 'button.subtitles')
  await has(root, '.track-list')
  click(root, '.track-list > div', label)
  await expect.poll(() => root.querySelector('.popover')).toBeNull()
}

/** What the subtitle settings say the timing is, after one press of `step` if there is any. */
const timing = async (root: ParentNode, step?: string) => {
  click(root, 'button.subtitles')
  await has(root, '.subtitle-options-btn')
  click(root, '.subtitle-options-btn')
  await has(root, '.offset-readout')
  const readout = () => root.querySelector('.offset-readout')!.textContent
  const before = readout()
  if (step) {
    click(root, '.sub-pill', step)
    await expect.poll(readout).not.toBe(before)
  }
  const after = readout()
  click(root, 'button.subtitles')
  await expect.poll(() => root.querySelector('.popover')).toBeNull()
  return after
}

it('is shared by the tracks of the file, and no other track takes it over', async () => {
  const fixture = '/languages.mkv'
  const size = Number((await fetch(fixture, { method: 'HEAD' })).headers.get('content-length'))
  if (!size) throw new Error('run `node scripts/fixture.mjs` to generate the test media')
  const read = async (from: number, length: number) =>
    (await fetch(fixture, { headers: { range: `bytes=${from}-${Math.min(from + length, size) - 1}` } })).arrayBuffer()
  const external = (id: string) => ({ id, language: 'fr', label: `Track ${id}`, format: 'srt' as const, content: '1\n00:00:01,000 --> 00:00:03,000\nBonsoir\n' })
  const { container: root } = await render(
    <MediaPlayer size={size} read={read} {...playerAssets} externalSubtitles={[external('one'), external('two')]} />, sized())
  await expect.poll(() => root.querySelector('video')!.readyState, { timeout: 30_000 }).toBeGreaterThan(2)

  expect(await timing(root, '+0.5s')).toBe('+0.5s')
  // off is not another track, so the timing is still there when the track is turned on again
  for (const label of ['Japanese', 'Disable', 'English (Full Subtitles)']) {
    await pickTrack(root, label)
    expect(await timing(root), label).toBe('+0.5s')
  }
  await pickTrack(root, 'Track one')
  expect(await timing(root, '-0.1s')).toBe('-0.1s')
  for (const label of ['Disable', 'Track one']) {
    await pickTrack(root, label)
    expect(await timing(root), label).toBe('-0.1s')
  }
  await pickTrack(root, 'Track two')
  expect(await timing(root, '+0.1s')).toBe('+0.1s')
  await pickTrack(root, 'Japanese')
  expect(await timing(root)).toBe('0.0s')
}, 60_000)
