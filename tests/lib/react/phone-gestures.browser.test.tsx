import { afterEach, describe, expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { createFakeRemoteMedia } from './remote-media.fixture'

const containers: HTMLElement[] = []

afterEach(() => {
  while (containers.length) containers.pop()!.remove()
})

const mount = async (options: { duration?: number, paused?: boolean } = {}) => {
  const container = document.createElement('div')
  container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 640px; height: 360px;'
  document.body.append(container)
  containers.push(container)
  const media = createFakeRemoteMedia({ duration: options.duration ?? 120 })
  if (options.paused === false) await media.play()
  const screen = await render(<MediaPlayer media={media} />, { container })
  await expect.poll(() => !!screen.container.querySelector('.video'), { timeout: 5_000 }).toBe(true)
  return { root: screen.container, video: screen.container.querySelector<HTMLElement>('.video')!, media }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('phone and hold gestures', () => {
  it('engages 2x on pointer hold while playing, restores prior rate on release, and suppresses pause click', async () => {
    const { root, video, media } = await mount({ paused: false })
    media.playbackRate = 1.25
    media.dispatchEvent(new Event('ratechange'))
    await expect.poll(() => media.playbackRate).toBe(1.25)

    const rect = video.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    const callsBefore = media.calls.length

    video.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, pointerType: 'touch', clientX: x, clientY: y }))
    await wait(420)
    expect(media.playbackRate).toBe(2)
    expect(root.querySelector('.gesture-pill')?.textContent).toContain('2x')

    video.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, pointerType: 'touch', clientX: x, clientY: y }))
    video.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }))
    expect(media.playbackRate).toBe(1.25)
    await expect.poll(() => root.querySelector('.gesture-pill')).toBeNull()
    expect(media.paused).toBe(false)
    expect(media.calls.slice(callsBefore)).not.toContain('pause')
  })

  it('cancels hold-to-2x when pointer moves more than 12 px and does not lower rate already at 2x or higher', async () => {
    const { root, video, media } = await mount({ paused: false })
    const rect = video.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2

    video.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 2, pointerType: 'touch', clientX: x, clientY: y }))
    video.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 2, pointerType: 'touch', clientX: x + 20, clientY: y }))
    await wait(420)
    expect(media.playbackRate).toBe(1)
    expect(root.querySelector('.gesture-pill')).toBeNull()
    video.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 2, pointerType: 'touch', clientX: x + 20, clientY: y }))

    media.playbackRate = 2.5
    media.dispatchEvent(new Event('ratechange'))
    video.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, pointerType: 'touch', clientX: x, clientY: y }))
    await wait(420)
    expect(media.playbackRate).toBe(2.5)
    expect(root.querySelector('.gesture-pill')).toBeNull()
    video.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 3, pointerType: 'touch', clientX: x, clientY: y }))
  })

  it('toggles controls on single touch tap, seeks -5s/+5s on double-tap, and accumulates triple-tap seek', async () => {
    const { root, video, media } = await mount({ duration: 120 })
    media.advanceTo(30)
    const rect = video.getBoundingClientRect()
    const leftX = rect.left + rect.width * 0.15
    const rightX = rect.left + rect.width * 0.85
    const y = rect.top + rect.height / 2
    const playerBox = () => root.querySelector<HTMLElement>('.video')!.parentElement!

    const tapAt = (clientX: number) => {
      video.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 10, pointerType: 'touch', clientX, clientY: y }))
      video.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 10, pointerType: 'touch', clientX, clientY: y }))
      video.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX, clientY: y }))
    }

    // Single tap hides controls.
    expect(playerBox().classList.contains('hide')).toBe(false)
    tapAt(leftX)
    await expect.poll(() => playerBox().classList.contains('hide')).toBe(true)

    // Immediate second tap on left restores controls and seeks -5s.
    tapAt(leftX)
    await expect.poll(() => playerBox().classList.contains('hide')).toBe(false)
    await expect.poll(() => media.currentTime).toBe(25)
    await expect.poll(() => root.querySelector('.gesture-seek.left')?.textContent).toBe('-5s')

    // Wait past burst window, then triple-tap right to accumulate +10s.
    await wait(700)
    tapAt(rightX)
    tapAt(rightX)
    await expect.poll(() => media.currentTime).toBe(30)
    tapAt(rightX)
    await expect.poll(() => media.currentTime).toBe(35)
    await expect.poll(() => root.querySelector('.gesture-seek.right')?.textContent).toBe('+10s')
  })
})
