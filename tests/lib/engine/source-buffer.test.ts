import { describe, expect, it } from 'vite-plus/test'

import { LABELS } from '../../../src/lib/labels'
import { updateSourceBuffer } from '../../../src/lib/engine/source-buffer'

/** A SourceBuffer that refuses every append the way the browser does: an `error` event after the call, and then an `updateend`. */
const refusing = () => {
  const sourceBuffer = new EventTarget() as EventTarget & { appendBuffer: () => void, updating: boolean }
  sourceBuffer.updating = false
  sourceBuffer.appendBuffer = () => { for (const type of ['error', 'updateend']) setTimeout(() => sourceBuffer.dispatchEvent(new Event(type))) }
  return sourceBuffer as unknown as SourceBuffer
}

describe('a media segment the browser rejects', () => {
  it('fails with the engine\'s label, so the overlay shows it in the player\'s language', async () => {
    const { appendBuffer } = updateSourceBuffer(refusing(), {} as MediaSource)
    const failure = await appendBuffer(new Uint8Array(4)).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect(failure).toMatchObject({ message: 'The browser rejected a media segment', label: LABELS.segmentRejected })
    expect((failure as Error).cause).toBeInstanceOf(Event)
  })

  it('fails again when it is tried again at once', async () => {
    const { appendBuffer } = updateSourceBuffer(refusing(), {} as MediaSource)
    for (let attempt = 0; attempt < 2; attempt++) await expect(appendBuffer(new Uint8Array(4))).rejects.toThrow()
  })
})
