import { describe, expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { playerAssets } from '../../../src/asset-urls'

/**
 * A media element that has failed is rebuilt, not reported.
 *
 * `MediaError` is terminal: the decoder is finished and every `appendBuffer` after it throws, so a
 * player that only reports the error is a dead rectangle until the viewer reloads the page. Firefox
 * reaches that state on its own over a slow source: when the source buffer runs dry it drains the
 * decoder so the frames still inside it get shown, clearing that drain needs a decoded sample to
 * resume from, and a seek into an empty buffer has none. Every packet after that comes back
 * `avcodec_send_packet error: End of file`. Reproduced twice against the live ripple deploy on
 * 2026-08-11, at which point playback was over for good.
 *
 * The failure is injected here rather than provoked, because provoking it needs a slow source and a
 * particular engine, and what has to be pinned is the RESPONSE: a new MediaSource every time,
 * nothing shown to the viewer, and a count kept so the session is still reportable afterwards.
 *
 * There is deliberately NO ceiling on the rebuilds. A viewer forty minutes into an episode is not
 * helped by a budget running out on a fault that is not the file's, so what fails again and again at
 * one place is left out of the film, and every failure stays on record.
 */
const FIXTURE = '/test-video.mkv'

const sized = () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 960px; height: 540px;'
  document.body.append(container)
  return { container }
}

const httpSource = async () => {
  const head = await fetch(FIXTURE, { method: 'HEAD' })
  if (!head.ok) return null
  const size = Number(head.headers.get('content-length'))
  if (!size) return null
  return {
    size,
    read: async (offset: number, length: number) => {
      const end = Math.min(offset + length, size) - 1
      if (end < offset) return new ArrayBuffer(0)
      const res = await fetch(FIXTURE, { headers: { range: `bytes=${offset}-${end}` } })
      return res.arrayBuffer()
    },
  }
}

describe('a media element that has failed', () => {
  it('is rebuilt every time, without troubling the viewer, and counted', async () => {
    const source = await httpSource()
    if (!source) {
      // eslint-disable-next-line no-console
      console.warn('skipped: run `node scripts/fixture.mjs` to generate the test media')
      return
    }

    const reported: unknown[] = []
    const screen = await render(
      <MediaPlayer
        {...source}
        {...playerAssets}
        title="Recovery"
        onPlaybackError={(error) => reported.push(error)}
      />,
      sized(),
    )

    const video = () => screen.container.querySelector('video')
    // the duration reaching the chrome is what says the pipeline got all the way through libav
    await expect.element(screen.getByText(/\/ 0:05$/), { timeout: 30_000 }).toBeInTheDocument()

    /**
     * A fresh MediaSource means a fresh object url, which is the cheapest honest proof that the
     * pipeline was rebuilt rather than merely poked. Nothing else about the element changes: the
     * same `<video>` is reused, which is the whole point of rebuilding in place.
     */
    const failAndWaitForRebuild = async (previousSrc: string) => {
      await expect
        .poll(() => {
          const element = video()
          if (!element) return false
          const src = element.src ?? ''
          if (src.startsWith('blob:') && src !== previousSrc) return true
          /**
           * Keep firing, because a real wedged element does.
           *
           * A single dispatch is a race: between tearing the old pipeline down and the new one
           * finishing its libav init there is a window with no `error` listener attached, and an
           * event that lands in it is simply dropped. Retrying cannot over-spend the restart
           * budget, because `playback.ts` latches `elementFailed` per pipeline, so every dispatch
           * after the first is a no-op until a NEW pipeline is listening.
           */
          element.dispatchEvent(new Event('error'))
          return false
        }, { timeout: 60_000, interval: 500 })
        .toBe(true)
      return video()!.src
    }

    // Four in a row, which is past where the old three-per-minute budget would have given up
    let src = video()!.src
    expect(src.startsWith('blob:')).toBe(true)
    for (let attempt = 1; attempt <= 4; attempt++) {
      src = await failAndWaitForRebuild(src)
      // nothing reaches the viewer, ever: a rebuild that worked is not their problem
      expect(reported, `failure ${attempt} should have been absorbed`).toEqual([])
    }

    /**
     * Absorbed is not the same as forgotten.
     *
     * The control bar offers the record only once there is something in it, and its accessible name
     * carries the count, so this asserts the log through the same surface a viewer would read it
     * through rather than through the store.
     */
    const errorsButton = () => screen.container.querySelector('button.errors') as HTMLButtonElement | null
    await expect.poll(() => !!errorsButton(), { timeout: 30_000 }).toBe(true)
    expect(errorsButton()!.getAttribute('aria-label')).toBe('Playback errors (4)')

    /**
     * Four failures, one row.
     *
     * They are the same failure repeated, which is what a source that stays broken produces, so they
     * fold into a single row carrying a count. The label above still says four, because the fold is
     * how the record is DRAWN and not what it holds: an unbounded list of one sentence repeated is
     * both unreadable and unbounded, and this is what fixes each.
     */
    errorsButton()!.click()
    await expect
      .poll(() => screen.container.querySelectorAll('.error-list .entry').length, { timeout: 10_000 })
      .toBe(1)
    expect(screen.container.querySelector('.error-list .count')?.textContent).toBe('×4')
    // Four rebuilds means four libav loads, hence the generous budget on the whole test.
  }, 420_000)

  it('is given time when it does not even start, and nothing of the film is lost', async () => {
    const screen = await render(<MediaPlayer {...(await httpSource())!} {...playerAssets} />, sized())
    const video = screen.container.querySelector('video')!
    await expect.poll(() => video.readyState, { timeout: 30_000 }).toBeGreaterThan(HTMLMediaElement.HAVE_METADATA)

    const starts: number[] = []
    video.addEventListener('loadstart', () => {
      starts.push(performance.now())
      if (starts.length < 5) video.dispatchEvent(new Event('error'))
    })
    video.dispatchEvent(new Event('error'))
    await expect.poll(() => starts.length === 5 && video.readyState, { timeout: 60_000 }).toBeGreaterThan(HTMLMediaElement.HAVE_METADATA)
    expect(starts[4]! - starts[3]!).toBeGreaterThan(900)
    expect(video.currentTime).toBe(0)
  }, 120_000)
})
