import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { inputToRemuxerInput } from '../../../src/lib/utils/source'

const url = 'https://example.test/video.mkv'
const LENGTH = 1_000_000

/** What the server answers to a range, and to HEAD, which names none. */
let answer: (range?: string) => Response | Promise<Response>
/** When it was asked, in seconds. */
let asked: number[]
const refuse = (status: number) => () => new Response(null, { status })
const gone = () => Promise.reject(new TypeError('Failed to fetch'))
/** Gives at most so many bytes at once, and hides Content-Range. */
const give = (most = LENGTH) => (range = 'bytes=0-') => {
  const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(range)!
  const start = Number(from)
  const end = Math.min(Number(to || LENGTH - 1), LENGTH - 1, start + most - 1)
  if (start > end) return new Response(null, { status: 416 })
  return new Response(new Uint8Array(end - start + 1), { status: 206, headers: { 'Content-Length': String(end - start + 1) } })
}

beforeEach(() => {
  vi.useFakeTimers()
  asked = []
  const from = performance.now()
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    asked.push((performance.now() - from) / 1000)
    return answer((init.headers as Record<string, string> | undefined)?.Range)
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

    answer = give()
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

it('is asked where it sends on to for all parts but the first, and at its own address again once that fails', async () => {
  const other = 'https://mirror.test/video.mkv?until=noon'
  const addresses: string[] = []
  let good = true
  vi.stubGlobal('fetch', async (address: string, { headers }: RequestInit) => {
    addresses.push(address)
    if (address === other && !good) return new Response(null, { status: 403 })
    const part = give()((headers as Record<string, string>).Range)
    Object.defineProperty(part, 'url', { value: other })
    return part
  })
  const source = await inputToRemuxerInput({ url, length: LENGTH })
  for (let i = 0; i < 3; i++) await source.read(i * 10, 10)
  expect(addresses).toEqual([url, other, other])
  good = false
  await expect(source.read(30, 10)).rejects.toThrow('HTTP 403')
  await vi.advanceTimersByTimeAsync(1000)
  good = true
  addresses.length = 0
  for (let i = 0; i < 2; i++) await source.read(30, 10)
  expect(addresses).toEqual([url, other])
})

describe('a server that hides Content-Range from other sites', () => {
  const withoutHead = (gives: typeof answer): typeof answer => (range) => range ? gives(range) : gone()
  /** Many let other sites read what they give, but not what they refuse. */
  const hidingRefusals: typeof answer = (range) => range === `bytes=${LENGTH}-` ? gone() : give()(range)

  it.each([
    ['HEAD', hidingRefusals],
    ['all that it gives', withoutHead(give())],
  ])('tells the length by %s', async (_, server) => {
    answer = server
    expect((await inputToRemuxerInput({ url })).length).toBe(LENGTH)
  })

  it.each([
    ['gives a film in pieces of its own size', give(100_000)],
    ['hides what it refuses', hidingRefusals],
  ])('does not without HEAD where it %s', async (_, server) => {
    answer = withoutHead(server)
    await expect(inputToRemuxerInput({ url })).rejects.toThrow('did not report its length')
  })
})
