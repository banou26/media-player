import type { Picture } from '../../../src/lib/engine/picture'

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { pictureChange, pictures } from '../../../src/lib/engine/picture'
import { createPictureInPicture, pictureInPictureMode } from '../../../src/lib/engine/picture-in-picture'
import { cornersVideo, FILE, mirrored, mistakes, photoOf, turned } from '../react/picture.fixture'

/**
 * The two shapes of picture in picture, and the loop that used to happen between them.
 *
 * Firefox has no W3C picture in picture API, so the old code took an "unsupported" branch that
 * called a fallback, and the React layer passed the player store's `togglePictureInPicture` as that
 * fallback. That field held this controller's own toggle, so every click recursed until the stack
 * blew. The fallback option is gone; these tests are what keeps it gone.
 */

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
})

/** A real, playing video element with real frames and no network: a canvas stream drives it. */
const playingVideo = async () => {
  const source = document.createElement('canvas')
  source.width = 320
  source.height = 180
  const context = source.getContext('2d')!
  context.fillStyle = '#c33'
  context.fillRect(0, 0, 320, 180)
  const paint = setInterval(() => {
    context.fillRect(Math.random() * 300, Math.random() * 160, 20, 20)
  }, 16)

  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = source.captureStream(30)
  const host = document.createElement('div')
  host.style.cssText = 'position:relative;width:640px;height:360px'
  host.append(video)
  document.body.append(host)
  await video.play()

  // The subtitle LAYER, with the canvas the engine composites over the frame inside it. That nesting
  // is the shape jassub 2 forces: the renderer owns the canvas and replaces it on every pipeline
  // rebuild, so the layer is the only element that lives as long as the player does.
  const subtitles = document.createElement('div')
  host.append(subtitles)
  const surface = paintedSurface()
  subtitles.append(surface)

  cleanups.push(() => { clearInterval(paint); host.remove() })
  return { video, subtitles, surface, host }
}

/** A stand-in for what the subtitle renderer mounts: a canvas with something visible on it. */
const paintedSurface = () => {
  const surface = document.createElement('canvas')
  surface.width = 320
  surface.height = 180
  surface.getContext('2d')!.fillRect(10, 150, 80, 10)
  return surface
}

const stub = (target: object, key: string, value: unknown) => {
  const had = Object.prototype.hasOwnProperty.call(target, key)
  const original = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
  cleanups.push(() => {
    if (had && original) Object.defineProperty(target, key, original)
    else delete (target as Record<string, unknown>)[key]
  })
}

const hide = (target: object, key: string) => {
  let current: object | null = target
  while (current) {
    if (Object.prototype.hasOwnProperty.call(current, key)) {
      const owner = current
      const original = Object.getOwnPropertyDescriptor(owner, key)
      delete (owner as Record<string, unknown>)[key]
      cleanups.push(() => {
        if (original) Object.defineProperty(owner, key, original)
      })
    }
    current = Object.getPrototypeOf(current)
  }
}

describe('picture in picture mode detection', () => {
  it('opens a window where the W3C api exists', () => {
    stub(HTMLVideoElement.prototype, 'requestPictureInPicture', async () => ({}) as PictureInPictureWindow)
    stub(Document.prototype, 'pictureInPictureEnabled', true)
    expect(pictureInPictureMode()).toBe('window')
  })

  it('burns in on Gecko, which has no window to open', () => {
    stub(HTMLVideoElement.prototype, 'requestPictureInPicture', undefined)
    stub(Document.prototype, 'pictureInPictureEnabled', false)
    stub(HTMLVideoElement.prototype, 'mozCaptureStream', () => {})
    expect(pictureInPictureMode()).toBe('burn-in')
  })

  it('offers nothing where neither arm can work, rather than a dead control', () => {
    stub(HTMLVideoElement.prototype, 'requestPictureInPicture', undefined)
    stub(Document.prototype, 'pictureInPictureEnabled', false)
    hide(HTMLVideoElement.prototype, 'mozCaptureStream')
    expect(pictureInPictureMode()).toBeNull()
  })

  it('does not mistake a withheld permission for a missing api', () => {
    // A permissions policy can turn pictureInPictureEnabled off on a browser that implements it
    // perfectly. That frame must not be handed the Gecko variant.
    stub(HTMLVideoElement.prototype, 'requestPictureInPicture', async () => ({}) as PictureInPictureWindow)
    stub(Document.prototype, 'pictureInPictureEnabled', false)
    hide(HTMLVideoElement.prototype, 'mozCaptureStream')
    expect(pictureInPictureMode()).toBeNull()
  })
})

describe('burn-in picture in picture', () => {
  it('completes a toggle instead of recursing, on a browser with no window api', async () => {
    const { video, subtitles } = await playingVideo()
    const warnings: unknown[] = []
    const realWarn = console.warn
    console.warn = (...args: unknown[]) => { warnings.push(args[0]) }
    cleanups.push(() => { console.warn = realWarn })

    const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
    cleanups.push(() => pip.destroy())

    // The old shape never returned here: it re-entered itself until the stack overflowed.
    await expect(pip.toggle()).resolves.toBeUndefined()
    expect(warnings.some((w) => String(w).includes('Maximum call stack'))).toBe(false)
  })

  it('makes the composite the picture, at a size the browser will offer to pop out', async () => {
    const { video, subtitles, host } = await playingVideo()
    const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
    cleanups.push(() => pip.destroy())
    await pip.toggle()

    const mirror = [...host.querySelectorAll('video')].find((el) => el !== video)!
    expect(mirror).toBeDefined()
    await expect.poll(() => mirror.videoWidth, { timeout: 3000 }).toBeGreaterThan(140)
    expect(mirror.videoHeight).toBeGreaterThan(140)

    // the real element must stay laid out: jassub sizes the subtitle canvas off its offset box, and
    // a collapsed box yields a composite with no subtitles in it. The LAYER is what gets hidden.
    expect(video.style.display).not.toBe('none')
    expect(video.offsetWidth).toBeGreaterThan(0)
    expect(video.style.opacity).toBe('0')
    expect(getComputedStyle(subtitles).visibility).toBe('hidden')
  })

  it('puts the real picture back, and only after the composite is gone', async () => {
    const { video, subtitles, host } = await playingVideo()
    video.style.opacity = '0.9'
    const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
    cleanups.push(() => pip.destroy())

    await pip.toggle()
    expect(host.querySelectorAll('video')).toHaveLength(2)

    await pip.toggle()
    expect(host.querySelectorAll('video')).toHaveLength(1)
    expect(video.style.opacity).toBe('0.9')
    expect(getComputedStyle(subtitles).visibility).toBe('visible')
  })

  /**
   * The subtitle canvas is replaced whenever the pipeline is rebuilt, which on Gecko is routine: an
   * audio track change or an element recovery does it, and burn-in is the Gecko-only mode.
   *
   * Hiding the CANVAS rather than the layer survives neither half of that. The replacement is never
   * hidden, so it paints the live line on top of the composite's burned-in one, which is the doubled
   * subtitles this mode exists to avoid; and `restore` then writes `visibility` back onto an element
   * that has left the tree, so the live surface would stay hidden for the rest of the session.
   *
   * The computed `visibility` is the probe rather than `style`, because it is what actually distinguishes
   * the two: a canvas inside a hidden layer is hidden, whatever its own style says.
   */
  it('keeps a replaced surface out of the composite, and gives it back afterwards', async () => {
    const { video, subtitles, surface, host } = await playingVideo()
    const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
    cleanups.push(() => pip.destroy())

    await pip.toggle()
    expect(host.querySelectorAll('video')).toHaveLength(2)

    // the rebuild: the renderer takes its canvas away and mounts a fresh one
    surface.remove()
    const replacement = paintedSurface()
    subtitles.append(replacement)

    expect(getComputedStyle(replacement).visibility, 'the replaced surface paints over the composite').toBe('hidden')

    await pip.toggle()
    expect(host.querySelectorAll('video')).toHaveLength(1)
    expect(getComputedStyle(replacement).visibility, 'the replaced surface never came back').toBe('visible')
  })

  it('burns page text in line by line, as the page breaks it, and squeezes none', async () => {
    const { video, subtitles, surface } = await playingVideo()
    surface.style.display = 'none'
    // a player wider than its film, and a cue as wide as its longest word, so that the second line wraps
    subtitles.style.cssText = 'position:absolute;width:960px;height:360px'
    const [box, cue] = [document.createElement('div'), document.createElement('div')]
    box.className = 'subtitle-cues-box'
    box.dir = 'rtl'
    box.style.cssText = 'width:min-content;font:40px/54px sans-serif;white-space:pre-line'
    cue.className = 'subtitle-cue-line'
    cue.style.padding = '2px 10px'
    cue.textContent = 'Unbelievable\nsurely unbreakable'
    box.append(cue)
    subtitles.append(box)

    const drawn: { text: string, line: number, squeezed: boolean, direction: string }[] = []
    stub(CanvasRenderingContext2D.prototype, 'fillText', function (this: CanvasRenderingContext2D, text: string, _x: number, y: number, most: number) {
      // the film is half as high as the layer, and so are the lines
      drawn.push({ text, line: Math.floor(y / 27), squeezed: this.measureText(text).width > most, direction: this.direction })
    })
    const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
    cleanups.push(() => pip.destroy())
    await pip.toggle()

    expect(drawn.slice(0, 3)).toEqual(['Unbelievable', 'surely', 'unbreakable'].map((text, line) => (
      { text, line, squeezed: false, direction: 'rtl' }
    )))
  })

  it('has page text as large and as low in the film of a player that is higher, as on a phone held upright', async () => {
    const { video, subtitles, surface } = await playingVideo()
    surface.style.display = 'none'
    subtitles.style.cssText = 'position:absolute;width:160px;height:400px'
    subtitles.insertAdjacentHTML('beforeend', '<div class="subtitle-cues-box" style="position:absolute;bottom:0;font:10px/20px sans-serif">'
      + '<div class="subtitle-cue-line">Hello</div></div>')
    const drawn: [font: string, y: number][] = []
    stub(CanvasRenderingContext2D.prototype, 'fillText', function (this: CanvasRenderingContext2D, _text: string, _x: number, y: number) {
      drawn.push([this.font, y])
    })
    const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
    cleanups.push(() => pip.destroy())
    await pip.toggle()

    // the film is twice as wide as the layer, and 180 high
    expect(drawn[0]).toEqual(['20px sans-serif', 160])
  })

  it('gives the media session back once it is off, and leaves it alone from then on', async () => {
    const { video, subtitles } = await playingVideo()
    cleanups.push(() => { navigator.mediaSession.playbackState = 'none' })
    const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
    cleanups.push(() => pip.destroy())
    await pip.toggle()
    expect(navigator.mediaSession.playbackState).toBe('playing')
    await pip.toggle()
    expect(navigator.mediaSession.playbackState).toBe('none')

    navigator.mediaSession.playbackState = 'paused'
    pip.destroy()
    expect(navigator.mediaSession.playbackState).toBe('paused')
  })

  it('lets a pause from the browser window stick, and resume again', async () => {
    const { video, subtitles, host } = await playingVideo()
    const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
    cleanups.push(() => pip.destroy())
    await pip.toggle()

    const mirror = [...host.querySelectorAll('video')].find((el) => el !== video)!
    await expect.poll(() => mirror.readyState, { timeout: 3000 }).toBeGreaterThan(0)

    // Firefox's window drives the popped out element directly. Its pause is the viewer's intent and
    // has to reach the real element, and the mirror must NOT be replayed underneath it: that is what
    // made the window's button read "playing" over a frozen picture with no way back.
    mirror.pause()
    await expect.poll(() => video.paused, { timeout: 2000 }).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(video.paused).toBe(true)
    expect(mirror.paused).toBe(true)

    await mirror.play()
    await expect.poll(() => video.paused, { timeout: 2000 }).toBe(false)
  })

  /**
   * Frame callbacks follow the browser window's rendering, which stops with that window minimized or off screen while
   * the picture in picture window is still shown. The composite stood still with them, and a 250 ms timer gave the
   * window 4 frames a second, under any video's frame rate.
   */
  it('keeps painting a playing video at a video frame rate when frame callbacks stop', async () => {
    const { video, subtitles } = await playingVideo()
    stub(video, 'requestVideoFrameCallback', () => 0)
    const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
    cleanups.push(() => pip.destroy())
    await pip.toggle()

    const drawn = vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage')
    cleanups.push(() => drawn.mockRestore())
    await new Promise((resolve) => setTimeout(resolve, 1000))

    expect(video.paused).toBe(false)
    expect(drawn.mock.calls.filter(([source]) => source === video).length).toBeGreaterThanOrEqual(24)
  })

  /** The subtitle surface stops with the frame callbacks, so its line would stay over a picture that moves on. */
  it('leaves out subtitles that fell behind the video while frame callbacks stopped', async () => {
    const { video, subtitles, surface } = await playingVideo()
    stub(video, 'requestVideoFrameCallback', () => 0)
    stub(video, 'currentTime', 10)
    const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
    cleanups.push(() => pip.destroy())
    await pip.toggle()

    const drawn = vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage')
    cleanups.push(() => drawn.mockRestore())
    const paints = (source: CanvasImageSource) => drawn.mock.calls.filter(([drawnSource]) => drawnSource === source).length

    video.currentTime = 11
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(paints(surface), 'a second behind is still drawn').toBeGreaterThan(0)

    drawn.mockClear()
    video.currentTime = 13
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(paints(video)).toBeGreaterThan(0)
    expect(paints(surface)).toBe(0)
  })

  it('keeps drawing subtitles after a paused seek when no frame callback fires', async () => {
    const { video, subtitles, surface } = await playingVideo()
    stub(video, 'requestVideoFrameCallback', () => 0)
    stub(video, 'currentTime', 0)
    const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
    cleanups.push(() => pip.destroy())
    await pip.toggle()

    video.pause()
    const drawn = vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage')
    cleanups.push(() => drawn.mockRestore())
    const paints = (source: CanvasImageSource) => drawn.mock.calls.filter(([drawnSource]) => drawnSource === source).length

    video.currentTime = 10
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(paints(surface), 'stale time without a seek stays skipped').toBe(0)

    drawn.mockClear()
    video.dispatchEvent(new Event('seeked'))
    const paintsAfterSeeked = paints(surface)
    expect(paintsAfterSeeked, 'seeked repaints subtitles immediately').toBeGreaterThan(0)
    await expect.poll(() => paints(surface), { timeout: 2000 }).toBeGreaterThan(paintsAfterSeeked)
  })

  it('does not copy a subtitle surface marked pending until it is ready', async () => {
    const { video, subtitles, surface } = await playingVideo()
    surface.dataset.pending = ''
    const drawn = vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage')
    cleanups.push(() => drawn.mockRestore())
    const paints = (source: CanvasImageSource) => drawn.mock.calls.filter(([drawnSource]) => drawnSource === source).length

    const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
    cleanups.push(() => pip.destroy())
    await pip.toggle()

    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(paints(video)).toBeGreaterThan(0)
    expect(paints(surface), 'a booting surface must not be copied before ready').toBe(0)

    delete surface.dataset.pending
    await expect.poll(() => paints(surface), { timeout: 2000 }).toBeGreaterThan(0)
  })

  it('does not report itself on after a destroy landing inside the metadata wait', async () => {
    const { video, subtitles, host } = await playingVideo()
    const states: boolean[] = []
    const pip = createPictureInPicture({
      video,
      subtitles,
      mode: 'burn-in',
      onBurnedInChange: (on) => states.push(on),
    })

    // `enter` awaits the mirror's metadata for up to a second. A destroy inside that window used to
    // resume afterwards and announce itself as on, over a session that no longer exists, leaving the
    // control lit with nothing behind it.
    const toggled = pip.toggle()
    pip.destroy()
    await toggled
    await new Promise((resolve) => setTimeout(resolve, 300))

    expect(states.at(-1) ?? false).toBe(false)
    expect(host.querySelectorAll('video')).toHaveLength(1)
    expect(video.style.opacity).not.toBe('0')
  })

  it('keeps a paused video paused when enter mirror.play fires after listeners attach', async () => {
    const { video, subtitles, host } = await playingVideo()
    video.pause()
    expect(video.paused).toBe(true)

    const playDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'play')!
    const nativePlay = playDesc.value as (this: HTMLMediaElement) => Promise<void>
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      ...playDesc,
      value(this: HTMLMediaElement) {
        if (this !== video) {
          // Fire the mirror `play` event after `loadedmetadata` so it always lands past `listen(mirror)`
          const fire = () => setTimeout(() => this.dispatchEvent(new Event('play')), 20)
          if (this.readyState > 0) fire()
          else this.addEventListener('loadedmetadata', fire, { once: true })
          return Promise.resolve()
        }
        return nativePlay.call(this)
      },
    })
    cleanups.push(() => Object.defineProperty(HTMLMediaElement.prototype, 'play', playDesc))

    const pip = createPictureInPicture({ video, subtitles, mode: 'burn-in' })
    cleanups.push(() => pip.destroy())
    await pip.toggle()
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(host.querySelectorAll('video')).toHaveLength(2)
    expect(video.paused, 'enter mirror play unpaused the paused video').toBe(true)
  })

})

const stubWindowPip = () => {
  let pipElement: Element | null = null
  const setPipElement = (el: HTMLVideoElement) => { pipElement = el }
  stub(HTMLVideoElement.prototype, 'requestPictureInPicture', async function (this: HTMLVideoElement) {
    setPipElement(this)
    return {} as PictureInPictureWindow
  })
  stub(Document.prototype, 'pictureInPictureEnabled', true)
  const pipElDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'pictureInPictureElement')
  Object.defineProperty(document, 'pictureInPictureElement', { configurable: true, get: () => pipElement })
  cleanups.push(() => {
    pipElement = null
    if (pipElDesc) Object.defineProperty(document, 'pictureInPictureElement', pipElDesc)
    else delete (document as unknown as Record<string, unknown>).pictureInPictureElement
  })
  stub(Document.prototype, 'exitPictureInPicture', async () => { pipElement = null })
  return { current: () => pipElement as HTMLVideoElement | null, clear: () => { pipElement = null } }
}

describe('window picture in picture', () => {
  it('keeps video paused in window mode when restarting the mirror fires play asynchronously', async () => {
    const { video, subtitles } = await playingVideo()
    const pipSlot = stubWindowPip()

    const pip = createPictureInPicture({ video, subtitles, mode: 'window' })
    cleanups.push(() => { pipSlot.clear(); pip.destroy() })
    await pip.toggle()
    const mirror = pipSlot.current()
    expect(mirror).not.toBeNull()
    // Let enter()'s own mirror boot play settle so only onMirrorPause's guard is under test.
    await new Promise((resolve) => setTimeout(resolve, 150))

    // Delay the mirror's `play` event past the `play()` promise microtask, as browsers queue media events.
    mirror!.play = () => {
      setTimeout(() => mirror!.dispatchEvent(new Event('play')), 20)
      return Promise.resolve()
    }
    mirror!.dispatchEvent(new Event('pause'))
    expect(video.paused).toBe(true)

    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(video.paused, 'mirror restart unpaused the video that was just paused').toBe(true)
  })

  it('does not let a stale mirror.play rejection clear syncing for a newer pause restart', async () => {
    const { video, subtitles } = await playingVideo()
    const pipSlot = stubWindowPip()

    const pip = createPictureInPicture({ video, subtitles, mode: 'window' })
    cleanups.push(() => { pipSlot.clear(); pip.destroy() })
    await pip.toggle()
    const mirror = pipSlot.current()!
    await new Promise((resolve) => setTimeout(resolve, 150))

    let rejectFirst!: (reason: unknown) => void
    let call = 0
    mirror.play = () => {
      call++
      if (call === 1) return new Promise<void>((_, reject) => { rejectFirst = reject })
      setTimeout(() => mirror.dispatchEvent(new Event('play')), 40)
      return Promise.resolve()
    }

    // First pause restart times out after FLUSH_FRAME_MS while its play() promise is still pending.
    mirror.dispatchEvent(new Event('pause'))
    await new Promise((resolve) => setTimeout(resolve, 140))
    // Second pause restart starts a fresh guard; the first play() then rejects late.
    mirror.dispatchEvent(new Event('pause'))
    rejectFirst(new Error('stale rejection'))
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(video.paused, 'stale rejection cleared syncing for the active restart').toBe(true)
  })
})

describe('a picture the viewer turned', () => {
  /** The player's box is 640 by 360, and its subtitles a white line across the lower part of the picture's 320 by 180. */
  const open = async (mode: 'window' | 'burn-in', width = 320, height = 180) => {
    const { video, stop } = await cornersVideo(width, height)
    const host = document.createElement('div')
    host.style.cssText = 'position:relative;width:640px;height:360px'
    video.style.cssText = 'width:100%;height:100%'
    const subtitles = document.createElement('div')
    const surface = Object.assign(document.createElement('canvas'), { width: 320, height: 180 })
    subtitles.append(surface)
    host.append(video, subtitles)
    document.body.append(host)
    const slot = mode === 'window' ? stubWindowPip() : undefined
    const pip = createPictureInPicture({ video, subtitles, mode })
    cleanups.push(() => { slot?.clear(); pip.destroy(); stop(); host.remove() })
    await pip.toggle()
    const mirror = slot ? slot.current()! : [...host.querySelectorAll('video')].find((element) => element !== video)!
    return {
      video,
      mirror,
      show: (picture: Picture) => {
        pictures.set(video, picture)
        video.dispatchEvent(new Event(pictureChange))
      },
      size: () => [mirror.videoWidth, mirror.videoHeight],
      photo: () => photoOf(mirror, mirror.videoWidth, mirror.videoHeight),
      say: () => {
        const context = surface.getContext('2d')!
        context.fillStyle = 'white'
        context.fillRect(0, 150, 320, 20)
      },
    }
  }

  it('has a window of its own shape, with the subtitles whole at the bottom', async () => {
    const { show, size, photo, say } = await open('window')
    expect(size()).toEqual([320, 180])
    show({ turn: 90, mirror: false, fill: false })
    await expect.poll(size, { timeout: 5_000 }).toEqual([180, 320])
    await expect.poll(() => mistakes(photo(), turned(FILE), 9 / 16), { timeout: 5_000 }).toEqual([])
    // the window has the shape of the picture, so there is nothing to fill
    show({ turn: 90, mirror: true, fill: true })
    await expect.poll(() => mistakes(photo(), turned(mirrored(FILE)), 9 / 16), { timeout: 5_000 }).toEqual([])
    expect(size()).toEqual([180, 320])

    say()
    // 180 of 320 wide, so 56% of the size: the line is 11 high, and ends 6 over the bottom
    await expect.poll(() => [2, 90, 177].map((x) => photo().at(x, 308)), { timeout: 5_000 }).toEqual(['white', 'white', 'white'])
    expect([298, 318].map((y) => photo().at(45, y))).not.toContain('white')
  })

  it('is burned in as the page shows it, in the player\'s own shape', async () => {
    const { show, size, photo, say } = await open('burn-in')
    expect(size()).toEqual([320, 180])
    show({ turn: 90, mirror: false, fill: false })
    await expect.poll(size, { timeout: 5_000 }).toEqual([640, 360])
    await expect.poll(() => mistakes(photo(), turned(FILE), 9 / 16), { timeout: 5_000 }).toEqual([])
    show({ turn: 90, mirror: false, fill: true })
    await expect.poll(() => mistakes(photo(), turned(FILE), 9 / 16, true), { timeout: 5_000 }).toEqual([])

    show({ turn: 90, mirror: false, fill: false })
    say()
    // as wide as the player, so over the black beside the picture too
    await expect.poll(() => [2, 320, 637].map((x) => photo().at(x, 320)), { timeout: 5_000 }).toEqual(['white', 'white', 'white'])
    expect([296, 344].map((y) => photo().at(20, y))).toEqual(['black', 'black'])
  })

  it('keeps the pixels of the file when burned in, for a window of the browser\'s that is larger than the player', async () => {
    const { mirror, show, size } = await open('burn-in', 1280, 720)
    expect(size()).toEqual([1280, 720])
    // on its side in the player's shape, and no larger than any composite is
    show({ turn: 90, mirror: false, fill: false })
    await expect.poll(size, { timeout: 5_000 }).toEqual([1920, 1080])
    show({ turn: 180, mirror: true, fill: false })
    await expect.poll(size, { timeout: 5_000 }).toEqual([1280, 720])
    Object.assign(mirror.parentElement!.style, { width: '200px', height: '600px' })
    show({ turn: 0, mirror: true, fill: false })
    await expect.poll(size, { timeout: 5_000 }).toEqual([640, 1920])
  })

  it('is the last one asked for, however fast, burned into a paused video', async () => {
    const { video, mirror, show, photo } = await open('burn-in')
    video.pause()
    await expect.poll(() => mirror.paused, { timeout: 5_000 }).toBe(true)
    show({ turn: 90, mirror: false, fill: false })
    await expect.poll(() => mistakes(photo(), turned(FILE), 9 / 16), { timeout: 5_000 }).toEqual([])
    // a quick second press, once the mirror has stopped again for the first
    await expect.poll(() => mirror.paused, { interval: 5, timeout: 5_000 }).toBe(true)
    show({ turn: 180, mirror: false, fill: false })
    await expect.poll(() => mistakes(photo(), turned(turned(FILE)), 16 / 9), { timeout: 5_000 }).toEqual([])
    expect(video.paused).toBe(true)
  })

  it('moves on when the video plays right after a turn, burned in', async () => {
    const { video, mirror, show } = await open('burn-in')
    video.pause()
    await expect.poll(() => mirror.paused, { timeout: 5_000 }).toBe(true)
    show({ turn: 90, mirror: false, fill: false })
    await video.play()
    const from = mirror.currentTime
    await expect.poll(() => mirror.currentTime - from, { timeout: 5_000 }).toBeGreaterThan(0.5)
  })
})
