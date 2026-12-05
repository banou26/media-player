import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { usePlayer } from '../../../src/lib/react/player'
import { createFakeRemoteMedia } from './remote-media.fixture'

const containers: HTMLElement[] = []

const sized = () => {
  const container = document.createElement('div')
  container.style.cssText = 'width: 640px; height: 360px;'
  document.body.append(container)
  containers.push(container)
  return { container }
}

afterEach(() => {
  vi.restoreAllMocks()
  while (containers.length) containers.pop()!.remove()
})

describe('player store creation', () => {
  it('combines features with no duplicate togglePictureInPicture warning while keeping PiP controls', async () => {
    const warn = vi.spyOn(console, 'warn')
    let readStore: (() => {
      hasMedia: boolean
      pip: boolean
      pipAvailability: string
      requestPictureInPicture: unknown
      exitPictureInPicture: unknown
      hasTogglePictureInPicture: boolean
    }) | undefined

    const Probe = () => {
      const store = usePlayer()
      readStore = () => ({
        hasMedia: Boolean(store.hasMedia),
        pip: store.pip,
        pipAvailability: store.pipAvailability,
        requestPictureInPicture: store.requestPictureInPicture,
        exitPictureInPicture: store.exitPictureInPicture,
        hasTogglePictureInPicture: 'togglePictureInPicture' in store,
      })
      return null
    }

    const screen = await render(
      <MediaPlayer media={createFakeRemoteMedia()}>
        <Probe />
      </MediaPlayer>,
      sized(),
    )

    await expect.poll(() => !!screen.container.querySelector('button.play') && !!readStore?.().hasMedia, {
      timeout: 5_000,
    }).toBe(true)

    const duplicateWarnings = warn.mock.calls
      .map((args) => args.map(String).join(' '))
      .filter((message) => message.includes('duplicate state key') && message.includes('togglePictureInPicture'))

    const snapshot = readStore?.()
    expect(duplicateWarnings).toEqual([])
    expect(typeof snapshot?.pip).toBe('boolean')
    expect(typeof snapshot?.pipAvailability).toBe('string')
    expect(typeof snapshot?.requestPictureInPicture).toBe('function')
    expect(typeof snapshot?.exitPictureInPicture).toBe('function')
    expect(snapshot?.hasTogglePictureInPicture).toBe(true)
  })
})
