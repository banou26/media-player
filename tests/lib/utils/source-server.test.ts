import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { inputToRemuxerInput } from '../../../src/lib/utils/source'

const url = 'https://example.test/video.mkv'
const LENGTH = 1_000_000

/** What the server answers to a range. */
let answer: (range: string) => Response | Promise<Response>
/** When it was asked, in seconds. */
let asked: number[]
const refuse = (status: number) => () => new Response(null, { status })
const gone = () => Promise.reject(new TypeError('Failed to fetch'))
const give = (range: string) => {
  const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range)!
  const start = Number(from)
  const end = Number(to)
  return new Response(new Uint8Array(end - start + 1), { status: 206 })
}

beforeEach(() => {
  vi.useFakeTimers()
  asked = []
  const from = performance.now()
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    asked.push((performance.now() - from) / 1000)
    return answer((init.headers as Record<string, string>).Range)
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a server that gives nothing for a while', () => {
  /** Reads twice at once, every second for so long, as a film and its previews do. Gives when the server was asked. */
  const read = async (source: Awaited<ReturnType<typeof inputToRemuxerInput>>, seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      await Promise.allSettled([source.read(0, 10), source.read(10, 10)])
      await vi.advanceTimersByTimeAsync(1000)
    }
    return [...new Set(asked)]
  }

  it.each([429, 503])('is asked ever less where it says HTTP %s, and at once again after it has answered', async (status) => {
    const source = await inputToRemuxerInput({ url, length: LENGTH })
    answer = refuse(status)
    expect(await read(source, 160)).toEqual([0, 1, 3, 7, 15, 31, 61, 91, 121, 151])

    answer = give
    await read(source, 30)
    asked = []
    answer = refuse(status)
    expect(await read(source, 6)).toEqual([190, 191, 193])
  })

  it('is asked again soon where it does not answer, which can be the network', async () => {
    const source = await inputToRemuxerInput({ url, length: LENGTH })
    answer = gone
    expect(await read(source, 10)).toEqual([0, 1, 2, 3, 5, 7, 9])
  })
})
