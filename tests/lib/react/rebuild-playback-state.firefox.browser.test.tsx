import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'

const SHORT_FILE = '/test-video.mkv'
const LONG_FILE = '/loud-tone.mkv'
const LANG_FILE = '/languages.mkv'
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

const sized = () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  return { container }
}

const httpSource = async (fixture: string) => {
  const head = await fetch(fixture, { method: 'HEAD' })
  const size = Number(head.headers.get('content-length'))
  expect(size, 'run `node scripts/fixture.mjs` to generate the test media').toBeGreaterThan(0)
  return {
    size,
    read: async (offset: number, length: number) => {
      const end = Math.min(offset + length, size) - 1
      if (end < offset) return new ArrayBuffer(0)
      return (await fetch(fixture, { headers: { range: `bytes=${offset}-${end}` } })).arrayBuffer()
    },
  }
}

/** Keeps the MediaSource open (never reaching EOF) by holding reads past 55% of a 30 s fixture until released. */
const openEndedSource = async (fixture = LONG_FILE) => {
  const base = await httpSource(fixture)
  let released = false
  const pending: (() => void)[] = []
  return {
    size: base.size,
    read: async (offset: number, length: number) => {
      // Allow the header and cues (near the end of the file, > 95%) through while holding the middle before EOF
      if (!released && offset > base.size * 0.55 && offset < base.size * 0.92) {
        await new Promise<void>((resolve) => { pending.push(resolve) })
      }
      return base.read(offset, length)
    },
    release: () => {
      released = true
      for (const resolve of pending.splice(0)) resolve()
    },
  }
}

const click = (element: Element | null | undefined) => {
  expect(element, 'control must exist').not.toBeNull()
  ;(element as HTMLElement).click()
}

const switchAudioTrack = async (root: Element, label: string) => {
  click(root.querySelector('button.settings'))
  const audioRow = () => [...root.querySelectorAll('.popover.menu > div')].find((el) => el.textContent === 'Audio')
  await expect.poll(() => !!audioRow(), { timeout: 5_000 }).toBe(true)
  click(audioRow())
  const target = () => [...root.querySelectorAll('.track-list > div')].find((el) => el.textContent?.replace('✓', '') === label)
  await expect.poll(() => !!target(), { timeout: 5_000 }).toBe(true)
  click(target())
}

/** Captures every MediaSource created while `run` executes so a test can trigger a real decode MediaError. */
const capturingMediaSources = async <T,>(run: (sources: MediaSource[]) => Promise<T>): Promise<T> => {
  const sources: MediaSource[] = []
  const Original = window.MediaSource
  class TrackedMediaSource extends Original {
    constructor() {
      super()
      sources.push(this)
    }
  }
  window.MediaSource = TrackedMediaSource
  try {
    return await run(sources)
  } finally {
    window.MediaSource = Original
  }
}

/** Waits until the MediaSource is open and idle, then triggers a real browser MediaError code 3. */
const triggerDecodeError = async (ms: MediaSource) => {
  await expect.poll(
    () => ms.readyState === 'open' && ![...ms.sourceBuffers].some((sb) => sb.updating),
    { timeout: 10_000, interval: 10 },
  ).toBe(true)
  ms.endOfStream('decode')
}

describe('pipeline rebuilds preserve play/pause state', () => {
  beforeEach(async () => {
    // a trusted gesture so unmuted autoplay is not refused by browser policy
    await userEvent.click(document.body)
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('stays paused on element recovery when autoplay is true and the viewer paused', async () => {
    const source = await openEndedSource()
    try {
      await capturingMediaSources(async (sources) => {
        const screen = await render(
          <MediaPlayer size={source.size} read={source.read} bufferSize={65_536} {...playerAssets} autoplay normalizeVolume={false} title="Paused recovery" />,
          sized(),
        )
        const video = () => screen.container.querySelector('video')!
        await expect.poll(() => !!video() && !video().paused && video().currentTime > 0.3, { timeout: 30_000 }).toBe(true)

        // Pause immediately before endOfStream('decode') with no wait in between, so Firefox's
        // synchronous video.error write races the queued `pause` event.
        const ms = sources.at(-1)!
        await expect.poll(
          () => ms.readyState === 'open' && ![...ms.sourceBuffers].some((sb) => sb.updating),
          { timeout: 10_000, interval: 10 },
        ).toBe(true)
        video().pause()
        const pausedAt = video().currentTime
        const firstSrc = video().src
        expect(video().paused).toBe(true)
        ms.endOfStream('decode')

        await expect.poll(() => video().src.startsWith('blob:') && video().src !== firstSrc && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
        await wait(400)
        expect(video().paused, 'paused playback resumed by itself after MediaError recovery').toBe(true)
        expect(video().currentTime).toBeCloseTo(pausedAt, 0)
      })
    } finally {
      source.release()
    }
  }, 60_000)

  it('stays paused on audio track switch when autoplay is true and the viewer paused', async () => {
    const source = await httpSource(LANG_FILE)
    const screen = await render(
      <MediaPlayer {...source} {...playerAssets} autoplay normalizeVolume={false} title="Paused audio switch" />,
      sized(),
    )
    const video = () => screen.container.querySelector('video')!
    await expect.poll(() => !!video() && !video().paused && video().currentTime > 0.3, { timeout: 30_000 }).toBe(true)

    video().pause()
    const firstSrc = video().src
    await switchAudioTrack(screen.container, 'Japanese')

    await expect.poll(() => video().src.startsWith('blob:') && video().src !== firstSrc && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
    await wait(400)
    expect(video().paused, 'paused playback resumed by itself after switching audio track').toBe(true)
  }, 60_000)

  it('resumes playing across back-to-back real MediaError recoveries even when autoplay is false', async () => {
    const source = await openEndedSource()
    try {
      await capturingMediaSources(async (sources) => {
        const screen = await render(
          <MediaPlayer size={source.size} read={source.read} bufferSize={65_536} {...playerAssets} autoplay={false} normalizeVolume={false} title="Playing recovery" />,
          sized(),
        )
        const video = () => screen.container.querySelector('video')!
        await expect.poll(() => !!video() && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
        video().muted = true
        await video().play()
        await expect.poll(() => video().currentTime > 0.3, { timeout: 10_000 }).toBe(true)

        const firstSrc = video().src
        await triggerDecodeError(sources.at(-1)!)
        await expect.poll(() => video().src.startsWith('blob:') && video().src !== firstSrc && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
        await expect.poll(() => !video().paused && video().currentTime > 0.5, { timeout: 10_000 }).toBe(true)

        const secondSrc = video().src
        await triggerDecodeError(sources.at(-1)!)
        await expect.poll(() => video().src.startsWith('blob:') && video().src !== secondSrc && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
        await expect.poll(() => !video().paused && video().currentTime > 0.7, { timeout: 10_000 }).toBe(true)
      })
    } finally {
      source.release()
    }
  }, 60_000)

  it('goes on playing when the element fails again right before it is sent to its place', async () => {
    const source = await httpSource(LONG_FILE)
    await capturingMediaSources(async (sources) => {
      let failed = ''
      const screen = await render(
        <MediaPlayer
          size={source.size}
          read={(offset, length) => {
            // the first read for its place, which lies between the beginning of the file and its index
            if (sources.length === 2 && offset > 0 && offset < source.size * 0.9) failed ||= video.src
            return source.read(offset, length)
          }}
          bufferSize={16_384}
          {...playerAssets}
          autoplay
          normalizeVolume={false}
          title="Fails again"
        />,
        sized(),
      )
      const video = screen.container.querySelector('video')!
      await expect.poll(() => video.currentTime, { timeout: 30_000 }).toBeGreaterThan(0.3)
      video.currentTime = 10
      await expect.poll(() => video.currentTime, { timeout: 30_000 }).toBeGreaterThan(10.3)
      vi.spyOn(video, 'error', 'get').mockImplementation(() => video.src === failed ? { code: 3, message: 'fails again' } as MediaError : null)
      // Chrome 151 pauses an element again that is played between its failure and the event that tells of it
      const { play, pause } = HTMLMediaElement.prototype
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
        const answer = play.call(this)
        if (this.error) pause.call(this)
        return answer
      })
      await triggerDecodeError(sources[0]!)
      await expect.poll(() => failed, { timeout: 30_000 }).not.toBe('')
      await wait(400)
      video.dispatchEvent(new Event('error'))
      await expect.poll(() => sources.length, { timeout: 30_000 }).toBe(3)
      await expect.poll(() => !video.paused && video.currentTime > 10.5, { timeout: 30_000 }).toBe(true)
    })
  }, 90_000)

  it('goes on playing when an error comes before the event of its own play', async () => {
    const source = await httpSource(LONG_FILE)
    await capturingMediaSources(async (sources) => {
      const screen = await render(
        <MediaPlayer {...source} bufferSize={16_384} {...playerAssets} autoplay normalizeVolume={false} title="Fails as it plays" />,
        sized(),
      )
      const video = screen.container.querySelector('video')!
      await expect.poll(() => video.currentTime, { timeout: 30_000 }).toBeGreaterThan(0.3)
      // as Chrome 151 does it where the damage follows at once: paused, then `error`, and only then `play` and `pause`
      const { play, pause } = HTMLMediaElement.prototype
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementationOnce(function (this: HTMLMediaElement) {
        const answer = play.call(this)
        pause.call(this)
        this.dispatchEvent(new Event('error'))
        return answer
      })
      await triggerDecodeError(sources[0]!)
      await expect.poll(() => sources.length, { timeout: 30_000 }).toBe(3)
      const from = video.currentTime
      await expect.poll(() => !video.paused && video.currentTime > from + 0.3, { timeout: 15_000 }).toBe(true)
    })
  }, 90_000)

  it('honours a viewer pause during a recovery', async () => {
    const source = await openEndedSource()
    try {
      await capturingMediaSources(async (sources) => {
        const screen = await render(
          <MediaPlayer size={source.size} read={source.read} bufferSize={65_536} {...playerAssets} autoplay normalizeVolume={false} title="Pause during a recovery" />,
          sized(),
        )
        const video = () => screen.container.querySelector('video')!
        await expect.poll(() => !!video() && !video().paused && video().currentTime > 0.3, { timeout: 30_000 }).toBe(true)

        // the error event comes before the element is taken down
        const firstSrc = video().src
        const failed = new Promise<void>((resolve) => {
          video().addEventListener('error', () => resolve(), { once: true })
        })
        await triggerDecodeError(sources.at(-1)!)
        await failed
        if (!video().paused) {
          video().pause()
          await expect.poll(() => video().src.startsWith('blob:') && video().src !== firstSrc && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
          await wait(400)
          expect(video().paused, 'viewer pause during a recovery was lost').toBe(true)
        } else {
          // On Chrome the element is already paused by the MediaError itself; verify recovery still completes cleanly
          await expect.poll(() => video().src.startsWith('blob:') && video().src !== firstSrc && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
        }
      })
    } finally {
      source.release()
    }
  }, 60_000)

  it('resumes playing after an audio track switch even when autoplay is false', async () => {
    const source = await httpSource(LANG_FILE)
    const screen = await render(
      <MediaPlayer {...source} {...playerAssets} autoplay={false} normalizeVolume={false} title="Playing audio switch" />,
      sized(),
    )
    const video = () => screen.container.querySelector('video')!
    await expect.poll(() => !!video() && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
    video().muted = true
    await video().play()
    await expect.poll(() => video().currentTime > 0.3, { timeout: 10_000 }).toBe(true)

    const firstSrc = video().src
    await switchAudioTrack(screen.container, 'Japanese')

    await expect.poll(() => video().src.startsWith('blob:') && video().src !== firstSrc && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
    await expect.poll(() => !video().paused && video().currentTime > 0.5, { timeout: 10_000 }).toBe(true)
  }, 60_000)

  it('leaves the film alone when the audio track that plays is picked, and reports its language', async () => {
    const languages: string[] = []
    const screen = await render(
      <MediaPlayer {...await httpSource(LANG_FILE)} {...playerAssets} normalizeVolume={false} onPreferredAudioLanguageChange={(language) => languages.push(language)} />,
      sized(),
    )
    const video = () => screen.container.querySelector('video')!
    await expect.poll(() => video()?.readyState, { timeout: 30_000 }).toBeGreaterThanOrEqual(2)
    const { src } = video()
    await switchAudioTrack(screen.container, 'English')
    await wait(400)
    expect(video().src).toBe(src)
    expect(languages).toEqual(['eng'])
  }, 60_000)

  it('keeps the speed on an audio track switch, one chosen while the film loads again too, and starts the next film without it', async () => {
    const source = await httpSource(LANG_FILE)
    let held = Promise.resolve()
    const read = async (offset: number, length: number) => { await held; return source.read(offset, length) }
    const screen = await render(<MediaPlayer size={source.size} read={read} {...playerAssets} normalizeVolume={false} />, sized())
    const video = () => screen.container.querySelector('video')!
    const loadedAfter = (src: string) =>
      expect.poll(() => video()?.src.startsWith('blob:') && video().src !== src && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
    await loadedAfter('')
    video().playbackRate = 1.5
    const first = video().src
    await switchAudioTrack(screen.container, 'Japanese')
    await loadedAfter(first)
    expect(video().playbackRate).toBe(1.5)

    let release = () => {}
    held = new Promise((resolve) => { release = resolve })
    await switchAudioTrack(screen.container, 'English')
    await expect.poll(() => video().src).toBe('')
    expect(video().playbackRate).toBe(1.5)
    video().playbackRate = 2
    release()
    await loadedAfter('')
    expect(video().playbackRate).toBe(2)

    const last = video().src
    await screen.rerender(<MediaPlayer {...await httpSource(SHORT_FILE)} {...playerAssets} normalizeVolume={false} />)
    await loadedAfter(last)
    expect(video().playbackRate).toBe(1)
  }, 90_000)

  it('keeps the speed on element recovery', async () => {
    const source = await openEndedSource()
    try {
      await capturingMediaSources(async (sources) => {
        const screen = await render(
          <MediaPlayer size={source.size} read={source.read} bufferSize={65_536} {...playerAssets} normalizeVolume={false} />,
          sized(),
        )
        const video = () => screen.container.querySelector('video')!
        await expect.poll(() => video()?.readyState, { timeout: 30_000 }).toBeGreaterThanOrEqual(2)
        video().playbackRate = 1.5
        const { src } = video()
        await triggerDecodeError(sources.at(-1)!)
        await expect.poll(() => video().src.startsWith('blob:') && video().src !== src && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
        expect(video().playbackRate).toBe(1.5)
      })
    } finally {
      source.release()
    }
  }, 60_000)

  it.each([true, false])('has the data of its place before it goes back there, playing: %s', async (playing) => {
    const source = await httpSource(LONG_FILE)
    const screen = await render(
      <MediaPlayer {...source} {...playerAssets} autoplay={playing} normalizeVolume={false} title="Back to its place" />,
      sized(),
    )
    const video = screen.container.querySelector('video')!
    await expect.poll(() => video.readyState >= 3, { timeout: 30_000 }).toBe(true)
    const seeked = new Promise((resolve) => video.addEventListener('seeked', resolve, { once: true }))
    video.currentTime = 8.4
    await seeked

    // where the element was sent, and whether the data for it was there
    const sent: [number, boolean][] = []
    video.addEventListener('seeking', () => {
      const { buffered, currentTime } = video
      sent.push([currentTime, [...Array(buffered.length)].some((_, i) => buffered.start(i) <= currentTime && currentTime < buffered.end(i))])
    })
    const clock = () => screen.container.querySelector('.time')?.textContent?.split(' ')[0]
    const firstSrc = video.src
    video.dispatchEvent(new Event('error'))
    await expect.poll(() => video.src !== firstSrc && sent.length && video.readyState >= 2 && !video.seeking, { timeout: 30_000 }).toBe(true)
    expect(sent).toEqual([[expect.closeTo(8.4, 0), true]])
    await expect.poll(clock).toMatch(/^0:0[89]$/)
    expect(video.paused).toBe(!playing)
  }, 60_000)

  it('does not restart an ended video on recovery when autoplay is true', async () => {
    const source = await httpSource(SHORT_FILE)
    const screen = await render(
      <MediaPlayer {...source} {...playerAssets} autoplay normalizeVolume={false} title="Ended recovery" />,
      sized(),
    )
    const video = () => screen.container.querySelector('video')!
    await expect.poll(() => !!video() && video().readyState >= 2 && video().duration > 0, { timeout: 30_000 }).toBe(true)
    video().currentTime = video().duration - 0.25
    await expect.poll(() => video().ended, { timeout: 15_000 }).toBe(true)

    const firstSrc = video().src
    video().dispatchEvent(new Event('error'))

    await expect.poll(() => video().src.startsWith('blob:') && video().src !== firstSrc && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
    await wait(400)
    expect(video().paused, 'ended playback restarted after recovery').toBe(true)
  }, 60_000)

  it('keeps saved position and play state when a rebuild is interrupted before onReady', async () => {
    const source = await httpSource(LANG_FILE)
    let holdReads = false
    let heldCount = 0
    const pending: (() => void)[] = []
    const read = async (offset: number, length: number) => {
      if (holdReads) {
        heldCount++
        await new Promise<void>((resolve) => { pending.push(resolve) })
      }
      return source.read(offset, length)
    }
    try {
      const screen = await render(
        <MediaPlayer size={source.size} read={read} {...playerAssets} autoplay={false} normalizeVolume={false} title="Interrupted rebuild" />,
        sized(),
      )
      const video = () => screen.container.querySelector('video')!
      await expect.poll(() => !!video() && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
      video().muted = true
      video().currentTime = 2.5
      await new Promise((done) => video().addEventListener('seeked', done, { once: true }))
      await video().play()
      await expect.poll(() => !video().paused && video().currentTime >= 2.6, { timeout: 10_000 }).toBe(true)

      const firstSrc = video().src
      // Hold reads so the first audio switch stalls before onReady while the element is cleared and paused
      holdReads = true
      await switchAudioTrack(screen.container, 'Japanese')
      await expect.poll(() => video().src === '' && heldCount > 0, { timeout: 10_000 }).toBe(true)
      expect(video().paused).toBe(true)
      expect(video().currentTime).toBe(0)

      // Trigger a second audio switch while the first rebuild has still never reached onReady
      await switchAudioTrack(screen.container, 'English')
      holdReads = false
      for (const release of pending.splice(0)) release()

      await expect.poll(() => video().src.startsWith('blob:') && video().src !== firstSrc && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
      await expect.poll(() => !video().paused && video().currentTime >= 2.5, { timeout: 15_000 }).toBe(true)
    } finally {
      holdReads = false
      for (const release of pending.splice(0)) release()
    }
  }, 60_000)

  it('autoplays a new media even when the previous media was paused', async () => {
    const first = await httpSource(SHORT_FILE)
    const second = await httpSource(LANG_FILE)
    expect(first.size).not.toBe(second.size)

    const screen = await render(
      <MediaPlayer {...first} {...playerAssets} autoplay normalizeVolume={false} title="First" />,
      sized(),
    )
    const video = () => screen.container.querySelector('video')!
    await expect.poll(() => !!video() && !video().paused && video().currentTime > 0.3, { timeout: 30_000 }).toBe(true)

    video().pause()
    expect(video().paused).toBe(true)
    const firstSrc = video().src

    await screen.rerender(<MediaPlayer {...second} {...playerAssets} autoplay normalizeVolume={false} title="Second" />)
    await expect.poll(() => video().src.startsWith('blob:') && video().src !== firstSrc && !video().paused && video().currentTime > 0.2, { timeout: 30_000 }).toBe(true)
    expect(video().currentTime).toBeLessThan(2)
  }, 60_000)

  it('stays paused when pause() is called before initial ready with autoplay true', async () => {
    const base = await httpSource(SHORT_FILE)
    let holdReads = true
    let heldCount = 0
    const pending: (() => void)[] = []
    const read = async (offset: number, length: number) => {
      if (holdReads) {
        heldCount++
        await new Promise<void>((resolve) => { pending.push(resolve) })
      }
      return base.read(offset, length)
    }
    try {
      const screen = await render(
        <MediaPlayer size={base.size} read={read} {...playerAssets} autoplay normalizeVolume={false} title="Pause before ready" />,
        sized(),
      )
      const video = () => screen.container.querySelector('video')!
      await expect.poll(() => !!video() && heldCount > 0, { timeout: 10_000 }).toBe(true)
      expect(video().paused).toBe(true)

      // Calling pause() on an already-paused element emits no 'pause' event
      video().pause()
      holdReads = false
      for (const release of pending.splice(0)) release()

      await expect.poll(() => video().readyState >= 2, { timeout: 30_000 }).toBe(true)
      await wait(400)
      expect(video().paused, 'autoplay overrode pause() called before initial ready').toBe(true)
    } finally {
      holdReads = false
      for (const release of pending.splice(0)) release()
    }
  }, 60_000)

  it('stays paused when pause() is called before size arrives with autoplay true', async () => {
    const source = await httpSource(SHORT_FILE)
    const screen = await render(
      <MediaPlayer {...playerAssets} autoplay normalizeVolume={false} title="Pause before metadata" />,
      sized(),
    )
    const video = () => screen.container.querySelector('video')!
    await expect.poll(() => !!video(), { timeout: 10_000 }).toBe(true)
    expect(video().paused).toBe(true)

    video().pause()
    await screen.rerender(
      <MediaPlayer {...source} {...playerAssets} autoplay normalizeVolume={false} title="Pause before metadata" />,
    )

    await expect.poll(() => video().readyState >= 2, { timeout: 30_000 }).toBe(true)
    await wait(400)
    expect(video().paused, 'autoplay overrode pause() called before size arrived').toBe(true)
  }, 60_000)

  it('keeps a speed chosen before size arrives', async () => {
    const screen = await render(<MediaPlayer {...playerAssets} normalizeVolume={false} />, sized())
    const video = () => screen.container.querySelector('video')!
    await expect.poll(() => !!video(), { timeout: 10_000 }).toBe(true)
    video().playbackRate = 1.5
    await screen.rerender(<MediaPlayer {...await httpSource(SHORT_FILE)} {...playerAssets} normalizeVolume={false} />)
    await expect.poll(() => video().readyState, { timeout: 30_000 }).toBeGreaterThanOrEqual(2)
    expect(video().playbackRate).toBe(1.5)
  }, 60_000)

  it('stays paused when pause() is called during an in-place rebuild while src is cleared', async () => {
    const source = await httpSource(LANG_FILE)
    let holdReads = false
    let heldCount = 0
    const pending: (() => void)[] = []
    const read = async (offset: number, length: number) => {
      if (holdReads) {
        heldCount++
        await new Promise<void>((resolve) => { pending.push(resolve) })
      }
      return source.read(offset, length)
    }
    try {
      const screen = await render(
        <MediaPlayer size={source.size} read={read} {...playerAssets} autoplay normalizeVolume={false} title="Pause during rebuild" />,
        sized(),
      )
      const video = () => screen.container.querySelector('video')!
      await expect.poll(() => !!video() && !video().paused && video().currentTime > 0.3, { timeout: 30_000 }).toBe(true)

      const firstSrc = video().src
      holdReads = true
      await switchAudioTrack(screen.container, 'Japanese')
      await expect.poll(() => video().src === '' && heldCount > 0, { timeout: 10_000 }).toBe(true)
      expect(video().paused).toBe(true)

      // Pause while the rebuild has cleared src and paused the element
      video().pause()
      holdReads = false
      for (const release of pending.splice(0)) release()

      await expect.poll(() => video().src.startsWith('blob:') && video().src !== firstSrc && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
      await wait(400)
      expect(video().paused, 'rebuild resumed playback after pause() called while src was cleared').toBe(true)
    } finally {
      holdReads = false
      for (const release of pending.splice(0)) release()
    }
  }, 60_000)

  it('stays paused when pause() is called during a recovery even if the element is already paused', async () => {
    const source = await openEndedSource()
    try {
      await capturingMediaSources(async (sources) => {
        const screen = await render(
          <MediaPlayer size={source.size} read={source.read} bufferSize={65_536} {...playerAssets} autoplay normalizeVolume={false} title="Pause during a recovery" />,
          sized(),
        )
        const video = () => screen.container.querySelector('video')!
        await expect.poll(() => !!video() && !video().paused && video().currentTime > 0.3, { timeout: 30_000 }).toBe(true)

        const firstSrc = video().src
        const failed = new Promise<void>((resolve) => {
          video().addEventListener('error', () => resolve(), { once: true })
        })
        await triggerDecodeError(sources.at(-1)!)
        await failed
        // Unconditional pause(): on Chrome video.paused is already true on MediaError, so no 'pause' event fires
        video().pause()

        await expect.poll(() => video().src.startsWith('blob:') && video().src !== firstSrc && video().readyState >= 2, { timeout: 30_000 }).toBe(true)
        await wait(400)
        expect(video().paused, 'error recovery resumed playback after pause()').toBe(true)
      })
    } finally {
      source.release()
    }
  }, 60_000)

  it('stays paused when pause() is called before initial ready and the pipeline rebuilds before ready', async () => {
    const base = await httpSource(SHORT_FILE)
    let holdReads = true
    let heldCount = 0
    const pending: (() => void)[] = []
    const read = async (offset: number, length: number) => {
      if (holdReads) {
        heldCount++
        await new Promise<void>((resolve) => { pending.push(resolve) })
      }
      return base.read(offset, length)
    }
    try {
      const screen = await render(
        <MediaPlayer size={base.size} read={read} bufferSize={65_536} {...playerAssets} autoplay normalizeVolume={false} title="Rebuild before ready" />,
        sized(),
      )
      const video = () => screen.container.querySelector('video')!
      await expect.poll(() => !!video() && heldCount > 0, { timeout: 10_000 }).toBe(true)
      expect(video().paused).toBe(true)

      // Viewer pauses on first load before onReady, then a prop change forces a pipeline rebuild before ready
      video().pause()
      await screen.rerender(
        <MediaPlayer size={base.size} read={read} bufferSize={131_072} {...playerAssets} autoplay normalizeVolume={false} title="Rebuild before ready" />,
      )
      holdReads = false
      for (const release of pending.splice(0)) release()

      await expect.poll(() => video().readyState >= 2, { timeout: 30_000 }).toBe(true)
      await wait(400)
      expect(video().paused, 'pre-ready pause was lost across a rebuild before initial ready').toBe(true)
    } finally {
      holdReads = false
      for (const release of pending.splice(0)) release()
    }
  }, 60_000)
})
