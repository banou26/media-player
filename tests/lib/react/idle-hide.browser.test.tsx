import { describe, expect, it } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { createFakeRemoteMedia } from './remote-media.fixture'
import { playerAssets } from '../../../src/asset-urls'
import { click, mouseTo, press, tap } from './cdp-input'

/**
 * The chrome hides three seconds after the mouse last moved, wherever it rests, the control bar
 * included, unless one of the bar's menus is open, which must not vanish while it is in use.
 *
 * The two kept apart on purpose: resting on the bar must hide, or "never hides" would pass, and
 * resting on an open menu must not, or "always hides" would.
 */
const AUTO_HIDE_DELAY = 3_000
const PAST_THE_DELAY = AUTO_HIDE_DELAY + 900

const MOUNTED = 'idle-hide-case'

/**
 * Cleared on the way IN rather than in an afterEach, so a case that fails still leaves the next one a
 * clean page. This hit tests by coordinate, and a leftover container sitting on top of the point
 * being probed would quietly measure the wrong element.
 */
const sized = () => {
  for (const stale of document.querySelectorAll(`.${MOUNTED}`)) stale.remove()
  const container = document.createElement('div')
  container.className = MOUNTED
  container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 960px; height: 540px; z-index: 1;'
  document.body.append(container)
  return { container }
}

/** The mouse arriving somewhere and then not moving again, which is the whole point. */
const restPointerOn = (element: Element) => {
  const { left, top, width, height } = element.getBoundingClientRect()
  const x = left + width / 2
  const y = top + height / 2
  element.dispatchEvent(new PointerEvent('pointermove', {
    clientX: x, clientY: y, bubbles: true, pointerId: 1, pointerType: 'mouse',
  }))
  return { x, y }
}

const chromeOf = (container: HTMLElement) => container.querySelector('.video')!.parentElement!

/**
 * The control bar's own box. The `hide` class only carries `cursor: none`. What a viewer actually
 * loses is this element's opacity, so a test about a black screen has to read the opacity rather than
 * trust the class to stand in for it.
 */
const controlBarOf = (container: HTMLElement) => container.querySelector('.actions')!.parentElement!

describe('the chrome going idle', () => {
  it('hides while the mouse is resting on the control bar', async () => {
    const { container } = sized()
    const screen = await render(<MediaPlayer media={createFakeRemoteMedia()} />, { container })
    await expect.poll(() => !!screen.container.querySelector('button.full-screen'), { timeout: 5000 }).toBe(true)

    const button = screen.container.querySelector('button.full-screen')!
    const at = restPointerOn(button)
    // the arm only means anything if the point really is on the button
    expect(document.elementFromPoint(at.x, at.y)?.closest('button.full-screen'), 'the probe never landed on the control')
      .not.toBeNull()

    await new Promise((resolve) => setTimeout(resolve, PAST_THE_DELAY))
    expect(chromeOf(container).className, 'the bar kept the chrome up under a resting mouse').toContain('hide')
    expect(getComputedStyle(controlBarOf(container)).opacity, 'the bar is still painted').toBe('0')
  }, 20_000)

  // pressed there, the mouse leaves the focus in the menu, where a key's would keep it up
  it('hides with a menu the mouse has used, once it rests on the picture', async () => {
    const { container } = sized()
    const media = createFakeRemoteMedia()
    const screen = await render(<MediaPlayer media={media} />, { container })
    await expect.poll(() => !!screen.container.querySelector('button.settings'), { timeout: 5000 }).toBe(true)

    const pressOn = async (find: () => Element | null | undefined) => {
      await expect.poll(find).toBeTruthy()
      const { left, top, width, height } = find()!.getBoundingClientRect()
      await click(left + width / 2, top + height / 2)
    }
    await pressOn(() => screen.container.querySelector('button.settings'))
    await pressOn(() => [...screen.container.querySelectorAll('.popover > div')].find((row) => row.textContent?.startsWith('Playback speed')))
    await pressOn(() => screen.container.querySelector('.playback-slider'))
    await expect.poll(() => media.playbackRate).not.toBe(1)

    await mouseTo(200, 100)
    // one for the player, not for the menu
    await userEvent.keyboard('k')
    expect(media.calls).toEqual(['play'])
    await new Promise((resolve) => setTimeout(resolve, PAST_THE_DELAY))
    expect(chromeOf(container).className, 'the menu stayed over the picture').toContain('hide')
  }, 20_000)

  it('stays up while the mouse is resting on an open menu', async () => {
    const { container } = sized()
    const screen = await render(<MediaPlayer media={createFakeRemoteMedia()} />, { container })
    await expect.poll(() => !!screen.container.querySelector('button.settings'), { timeout: 5000 }).toBe(true)

    ;(screen.container.querySelector('button.settings') as HTMLButtonElement).click()
    await expect.poll(() => screen.container.querySelector('.popover.menu'), { timeout: 3000 }).not.toBeNull()
    const menu = screen.container.querySelector('.popover.menu')!
    const at = restPointerOn(menu)
    expect(document.elementFromPoint(at.x, at.y)?.closest('.popover.menu'), 'the probe never landed on the menu')
      .not.toBeNull()

    await new Promise((resolve) => setTimeout(resolve, PAST_THE_DELAY))
    expect(chromeOf(container).className, 'the menu vanished from under the pointer').not.toContain('hide')
  }, 20_000)

  it('stays up while a finger has a menu open, and hides under a tap on the picture', async () => {
    const { container } = sized()
    const screen = await render(<MediaPlayer media={createFakeRemoteMedia()} />, { container })
    await expect.poll(() => !!screen.container.querySelector('button.settings'), { timeout: 5000 }).toBe(true)
    // hides it, then shows it for the length of the delay
    await tap(300, 100)
    await expect.poll(() => chromeOf(container).className).toContain('hide')
    await tap(300, 100)
    await expect.poll(() => chromeOf(container).className).not.toContain('hide')
    const { left, top, width, height } = screen.container.querySelector('button.settings')!.getBoundingClientRect()
    await tap(left + width / 2, top + height / 2)
    await expect.poll(() => !!screen.container.querySelector('.popover.menu')).toBe(true)

    await new Promise((resolve) => setTimeout(resolve, PAST_THE_DELAY))
    expect(chromeOf(container).className, 'the menu vanished while it was open').not.toContain('hide')

    await tap(300, 100)
    await expect.poll(() => screen.container.querySelector('.popover')).toBeNull()
    await expect.poll(() => chromeOf(container).className).toContain('hide')
  }, 20_000)

  it('stays up while the mouse holds the seekbar still, and hides once it lets go', async () => {
    const { container } = sized()
    const screen = await render(<MediaPlayer media={createFakeRemoteMedia()} />, { container })
    await expect.poll(() => !!screen.container.querySelector('button.full-screen'), { timeout: 5000 }).toBe(true)

    const { left, top, width, height } = screen.container.querySelector('.progress-bar .padding')!.getBoundingClientRect()
    const x = left + width / 2
    const y = top + height / 2
    expect(document.elementFromPoint(x, y)?.closest('.progress-bar'), 'the probe never landed on the seekbar').not.toBeNull()
    await mouseTo(x, y)
    await press('mousePressed', x, y)

    await new Promise((resolve) => setTimeout(resolve, PAST_THE_DELAY))
    const whileHeld = chromeOf(container).className
    await press('mouseReleased', x, y)
    expect(whileHeld, 'the bar vanished in the middle of a seek').not.toContain('hide')

    await new Promise((resolve) => setTimeout(resolve, PAST_THE_DELAY))
    expect(chromeOf(container).className, 'the bar stayed up after the button was let go').toContain('hide')
  }, 20_000)

  it('still hides when the mouse is resting on the picture', async () => {
    const { container } = sized()
    const screen = await render(<MediaPlayer media={createFakeRemoteMedia()} />, { container })
    await expect.poll(() => !!screen.container.querySelector('button.full-screen'), { timeout: 5000 }).toBe(true)

    const picture = screen.container.querySelector('.video')!
    // the middle of the picture, well clear of the control bar at the bottom
    const { left, top, width } = picture.getBoundingClientRect()
    picture.dispatchEvent(new PointerEvent('pointermove', {
      clientX: left + width / 2, clientY: top + 40, bubbles: true, pointerId: 1, pointerType: 'mouse',
    }))

    await new Promise((resolve) => setTimeout(resolve, PAST_THE_DELAY))
    expect(chromeOf(container).className, 'the chrome never goes idle any more').toContain('hide')
  }, 20_000)

  // as the next film of a queue does
  it('hides over a film that starts by itself, and stays up over one that waits to be played', async () => {
    const { container } = sized()
    const media = createFakeRemoteMedia()
    const screen = await render(<MediaPlayer media={media} />, { container })
    await expect.poll(() => !!screen.container.querySelector('button.full-screen'), { timeout: 5000 }).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, PAST_THE_DELAY))
    expect(chromeOf(container).className).not.toContain('hide')

    await media.play()
    await new Promise((resolve) => setTimeout(resolve, PAST_THE_DELAY))
    expect(chromeOf(container).className, 'the controls stayed over the picture').toContain('hide')
  }, 20_000)

  // Safari starts a film before it knows of its sound, and only then lets it wait for a tap
  it('stays up over a film that is stopped as soon as it has started', async () => {
    const { container } = sized()
    const media = createFakeRemoteMedia()
    const screen = await render(<MediaPlayer media={media} />, { container })
    await expect.element(screen.getByRole('button', { name: 'Play', exact: true })).toBeInTheDocument()

    await media.play()
    await expect.element(screen.getByRole('button', { name: 'Pause', exact: true })).toBeInTheDocument()
    media.pause()
    await new Promise((resolve) => setTimeout(resolve, PAST_THE_DELAY))
    expect(chromeOf(container).className, 'nothing said that the film waits').not.toContain('hide')
  }, 20_000)

  /**
   * With nothing loaded the chrome must stay up, whatever the pointer does.
   *
   * Hiding is only ever undone by a pointer move over the player. That is a fair bet while something is
   * playing and a bad one when the box is empty: three seconds after mount the controls, the title and
   * the cursor all went, leaving a big black rectangle giving the viewer no reason to think there was a
   * player there to wave at.
   *
   * Deliberately the SAME gesture as the case above, resting on the picture, which is the one that must
   * still hide when media is loaded. The two together are what separates this from having simply turned
   * auto-hide off.
   */
  it('stays up when there is no media at all', async () => {
    const { container } = sized()
    // assets but no source, which is what an app mounts before the viewer has picked a file
    const screen = await render(<MediaPlayer {...playerAssets} />, { container })
    await expect.poll(() => !!screen.container.querySelector('button.full-screen'), { timeout: 5000 }).toBe(true)

    const picture = screen.container.querySelector('.video')!
    const { left, top, width } = picture.getBoundingClientRect()
    picture.dispatchEvent(new PointerEvent('pointermove', {
      clientX: left + width / 2, clientY: top + 40, bubbles: true, pointerId: 1, pointerType: 'mouse',
    }))

    await new Promise((resolve) => setTimeout(resolve, PAST_THE_DELAY))
    expect(chromeOf(container).className, 'an empty player hid its own controls, leaving a black screen')
      .not.toContain('hide')
    // what the viewer is actually left looking at
    expect(getComputedStyle(controlBarOf(container)).opacity, 'the control bar faded out over an empty player')
      .not.toBe('0')
  }, 20_000)
})
