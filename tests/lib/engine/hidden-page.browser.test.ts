import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { startPlayback } from '../../../src/lib/engine'
import { playerAssets } from '../../../src/asset-urls'

const FILM = '/test-video.mkv'
const LIMIT = 15_000
const SHORT_LIMIT = 200

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
  vi.restoreAllMocks()
})

/**
 * What Chrome does with a film in a tab that was opened in the background: its MediaSource stays closed until the tab is
 * shown. Playwright tells every page that it is seen, so the hidden tab is a stand-in here.
 */
const hiddenTab = () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  const { set } = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')!
  const video = document.createElement('video')
  video.muted = true
  let source: string | undefined
  vi.spyOn(video, 'src', 'set').mockImplementation((url) => { source = url })
  return {
    video,
    waits: () => source !== undefined,
    show: ({ opens }: { opens: boolean }) => {
      visibility.mockReturnValue('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      if (opens) set!.call(video, source)
    },
  }
}

const start = async (video: HTMLVideoElement) => {
  const size = Number((await fetch(FILM, { method: 'HEAD' })).headers.get('content-length'))
  const subtitles = document.createElement('div')
  document.body.append(video, subtitles)
  cleanups.push(() => { video.remove(); subtitles.remove() })
  return startPlayback({
    videoElement: video,
    subtitleContainer: subtitles,
    length: size,
    read: async (offset, length) =>
      (await fetch(FILM, { headers: { range: `bytes=${offset}-${Math.min(offset + length, size) - 1}` } })).arrayBuffer(),
    ...playerAssets,
  })
}

describe('a film in a tab that was opened in the background', () => {
  beforeEach(() => {
    const { setTimeout } = globalThis
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) =>
      setTimeout(run, ms === LIMIT ? SHORT_LIMIT : ms)) as typeof globalThis.setTimeout)
  })

  it('opens when the tab is shown, however long that takes', async () => {
    const tab = hiddenTab()
    const outcome = vi.fn()
    const started = start(tab.video)
    started.then(() => outcome('started'), outcome)
    await expect.poll(tab.waits, { timeout: 15_000 }).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 5 * SHORT_LIMIT))
    expect(outcome).not.toHaveBeenCalled()

    tab.show({ opens: true })
    const controller = await started
    cleanups.push(() => controller.destroy())
    await expect.poll(() => tab.video.readyState, { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
  }, 40_000)

  it('is given up where it does not open in a tab that is shown', async () => {
    const tab = hiddenTab()
    const started = expect(start(tab.video)).rejects.toThrow('The MediaSource never opened')
    await expect.poll(tab.waits, { timeout: 15_000 }).toBe(true)
    tab.show({ opens: false })
    await started
  }, 40_000)
})
