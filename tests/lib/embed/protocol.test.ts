import type { Remote } from 'osra'
import type { WireOption } from '../../../src/lib/embed/protocol'

import { expose, transfer } from 'osra'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { keyOf, pack, unpack, valueAt } from '../../../src/lib/embed/protocol'

const ends: AbortController[] = []
afterEach(() => { for (const end of ends.splice(0)) end.abort() })

/** Both ends of a real port, as `packages.mount` hands them out. */
const connect = async <T,>(payload: unknown) => {
  const { port1, port2 } = new MessageChannel()
  const end = new AbortController()
  ends.push(end)
  const options = { key: 'test', unregisterSignal: end.signal }
  const [remote] = await Promise.all([
    expose({}, { transport: port1, ...options }) as Promise<Remote<T>>, expose(payload as never, { transport: port2, ...options }),
  ])
  return remote
}

describe('the options of an embedded player', () => {
  it('cross a port with their functions in place, each calling the one the app has now', async () => {
    const asked: unknown[] = []
    const options: Record<string, unknown> = {
      title: 'One',
      episodeNavigation: { previous: null, next: { title: 'Two', request: () => { asked.push('next') } } },
      externalSubtitles: [{ id: 'a', content: 'text' }, { id: 'b', load: async () => 'loaded' }],
      read: async (offset: number, size: number) => new Uint8Array(size).fill(offset).buffer,
      preferredSubtitleLanguage: null,
      blob: new Blob(['bytes']),
      startAt: undefined,
    }
    let received: Record<string, any> = {}
    const app = await connect<{ call: (path: string, args: unknown[]) => Promise<unknown> }>({
      call: async (path: string, args: unknown[]) => {
        const answer = await (valueAt(options, path) as (...args: unknown[]) => unknown)(...args)
        return answer instanceof ArrayBuffer ? transfer(answer) : answer
      },
    })
    const player = await connect<{ show: (options: WireOption[]) => void }>({
      show: (sent: WireOption[]) => { received = Object.fromEntries(sent.map((option) => [option[0], unpack(option, (path, args) => app.call(path, args))])) },
    })
    await player.show(Object.entries(options).map(([name, value]) => pack(name, value)))

    expect(received.title).toBe('One')
    expect('startAt' in received && received.startAt).toBeUndefined()
    expect(received.preferredSubtitleLanguage).toBeNull()
    expect(await received.blob.text()).toBe('bytes')
    expect(received.episodeNavigation).toEqual({ previous: null, next: { title: 'Two', request: expect.any(Function) } })
    await received.episodeNavigation.next.request()
    expect(asked).toEqual(['next'])
    expect(received.externalSubtitles[0]).toEqual({ id: 'a', content: 'text' })
    expect(await received.externalSubtitles[1].load()).toBe('loaded')
    expect([...new Uint8Array(await received.read(7, 3))]).toEqual([7, 7, 7])

    // a new closure needs no new message
    options.read = async () => new Uint8Array([1]).buffer
    expect([...new Uint8Array(await received.read(7, 3))]).toEqual([1])
  })

  it('are told apart by content, and pictures by which one they are', () => {
    const key = (value: unknown) => keyOf(pack('option', value))
    expect(key({ next: { title: 'Two', request: () => 1 } })).toBe(key({ next: { title: 'Two', request: () => 2 } }))
    expect(key({ next: { title: 'Two' } })).not.toBe(key({ next: { title: 'Two', request: () => 2 } }))
    const [one, other] = [new Blob(['a']), new Blob(['a'])]
    expect(key([{ blob: one }])).toBe(key([{ blob: one }]))
    expect(key([{ blob: one }])).not.toBe(key([{ blob: other }]))
    // null asks for something, such as no subtitles, where a missing option asks for nothing
    expect(key(null)).not.toBe(key(undefined))
  })

  it('never reach outside of the option they belong to', () => {
    const value = unpack(['title', 'One', ['title.length.constructor', '__proto__.polluted', 'other.request']], async () => {})
    expect(value).toBe('One')
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined()
  })
})
