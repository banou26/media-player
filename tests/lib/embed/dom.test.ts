import { describe, expect, it, vi } from 'vite-plus/test'

import { PLAYER_PACKAGE, PLAYER_PROTOCOL, PLAYER_WIDGET, prepareEmbeddedPlayer } from '../../../src/lib/embed/dom'

describe('embed DOM identifiers and prepareEmbeddedPlayer', () => {
  it('exports the shared hosted widget identifiers', () => {
    expect(PLAYER_PACKAGE).toBe('npm:@banou/media-player')
    expect(PLAYER_WIDGET).toBe('player')
    expect(PLAYER_PROTOCOL).toBe('fkn-video-player@1')
  })

  it('forwards the shared identifiers and optional signal to prepareWidget and returns its result', async () => {
    const result = { ready: true }
    const prepareWidget = vi.fn(async () => result)
    expect(await prepareEmbeddedPlayer(prepareWidget)).toBe(result)
    expect(prepareWidget).toHaveBeenCalledWith(PLAYER_PACKAGE, {
      widget: PLAYER_WIDGET,
      protocol: PLAYER_PROTOCOL,
    })

    const controller = new AbortController()
    await prepareEmbeddedPlayer(prepareWidget, { signal: controller.signal })
    expect(prepareWidget).toHaveBeenLastCalledWith(PLAYER_PACKAGE, {
      widget: PLAYER_WIDGET,
      protocol: PLAYER_PROTOCOL,
      signal: controller.signal,
    })
  })
})
