import { fetch } from '@banou/ponyfill/fetch'

const fromBlob = ({ blob, name }: { blob: Blob, name?: string }) => ({
  length: blob.size,
  name: name ?? (blob instanceof File ? blob.name : undefined),
  read: (offset: number, size: number) => blob.slice(offset, offset + size).arrayBuffer(),
})

/** Why a server's answer is of no use, with its status. */
export const refusal = ({ status }: Response) =>
  Object.assign(new Error(`The source could not be read: HTTP ${status}`), { status })

/** Whether an answer, or the error made of one, says that the server has no time for now. */
export const isBusy = (answer: unknown) => [429, 503].includes((answer as Partial<Response> | undefined)?.status ?? 0)

/** The size of a file whose server hides Content-Range from other sites, or 0 where that stays unknown. */
export const hiddenLength = async (url: string, options?: RequestInit) => {
  const ask = async (init: RequestInit) => {
    // what no page may read is an error
    const response = await fetch(url, { ...options, ...init }).catch(() => Response.error())
    void response.body?.cancel()
    return response
  }
  const from = (offset: number) => ask({ headers: { Range: `bytes=${offset}-` } })
  const sizeOf = ({ ok, headers }: Response) => ok ? Number(headers.get('Content-Length')) : 0
  const told = sizeOf(await ask({ method: 'HEAD' }))
  if (told) return told
  const given = sizeOf(await from(0))
  // one that gives a file in pieces of its own size has more behind the first
  return given && (await from(given)).status === 416 ? given : 0
}

const probeLength = async (url: string, credentials?: RequestCredentials) => {
  const response = await fetch(url, { headers: { Range: 'bytes=0-1' }, credentials })
  // a server without ranges sends the whole file, and a radio does not end, on one of the six connections to it
  if (response.status !== 206) void response.body?.cancel()
  if (!response.ok) throw refusal(response)
  const fromRange = response.headers.get('Content-Range')?.split('/').at(1)
  const length = fromRange ? Number(fromRange)
    : response.status === 206 ? await hiddenLength(url, { credentials }) : Number(response.headers.get('Content-Length'))
  if (!Number.isFinite(length) || length <= 0) throw new Error('The source did not report its length')
  if (!fromRange && response.status !== 206) throw new Error('The source does not support range requests')
  return length
}

const fromUrl = async (
  { url, length: _length, name, credentials }: {
    url: string
    length?: number
    name?: string
    credentials?: RequestCredentials
  }
) => {
  const length = _length ?? await probeLength(url, credentials)
  // where the server sends the reader on to, so that only the first part takes the way there
  let address = url
  let caching: RequestCache = 'default'
  let failures = 0
  let failure: unknown
  let restsUntil = 0
  const read = async (offset: number, size: number) => {
    /*
     * A read that starts at or past the end answers empty, the way slicing a Blob does.
     *
     * Without this the range comes out as `bytes=<offset>-<length-1>` with the last byte before the
     * first, which is not a range a server can satisfy: it answers 416 and the read throws, so the
     * demuxer's ordinary walk into EOF surfaces as "Reading the video file failed" on a file that is
     * perfectly fine. The blob arm has always returned empty here, so this is also what makes the two
     * arms of `inputToRemuxerInput` behave the same.
     */
    const end = Math.min(offset + size, length) - 1
    if (end < offset) return new ArrayBuffer(0)
    /** The part, or nothing where the server sends the whole file instead, which can be gigabytes. */
    const ask = async (cache: RequestCache) => {
      const response = await fetch(address, { headers: { Range: `bytes=${offset}-${end}` }, credentials, cache })
      if (!response.ok) throw refusal(response)
      address = response.url || url
      if (response.status === 206 || end - offset + 1 === length) return response.arrayBuffer()
      void response.body?.cancel()
    }
    // The film, its previews and the analysis of its sound all try again by themselves, and a server that counts what a
    // visitor asks counts what it refuses too. So after a failure they fail here for a while, longer each time.
    if (performance.now() < restsUntil) throw failure
    const before = failures
    try {
      // With one part in its cache, Chromium 151 asks for the next one only `If-Range` the file is still the same. A server
      // that does not know its own tag again then sends all of it, as Wikimedia's, whose tags have no quotes.
      const part = await ask(caching) ?? await ask(caching = 'no-store')
      if (!part) throw new Error('The source does not support range requests')
      failures = 0
      return part
    } catch (cause) {
      failure = cause
      failures = before + 1
      // it can be good for some time only
      address = url
      // anything else can be the network, which may be back soon
      const [first, most] = isBusy(cause) ? [1_000, 30_000] : [250, 2_000]
      restsUntil = performance.now() + Math.min(first * 2 ** before, most)
      throw cause
    }
  }
  return { length, name, read, readsDownload: true }
}

/**
 * A source resolved down to what the remuxer needs: a total length and a byte-range reader, and whether each read
 * is a download, which the player's `readsDownload` takes.
 */
export type RemuxerInput = {
  length: number
  name?: string
  read: (offset: number, size: number) => Promise<ArrayBuffer>
  readsDownload?: boolean
}

export const inputToRemuxerInput = async (
  params:
    | Parameters<typeof fromBlob | typeof fromUrl>[0]
    // the general arm. `length` is required: nothing downstream can seek or report a duration
    // without it, and a caller supplying its own reader already knows the total.
    | {
      length: number
      name?: string
      read: (offset: number, size: number) => Promise<ArrayBuffer>
    }
// declared rather than inferred, so all three arms are checked against one contract
): Promise<RemuxerInput> => {
  if ('blob' in params) return fromBlob(params)
  if ('url' in params) return fromUrl(params)
  if ('read' in params) return { length: params.length, name: params.name, read: params.read }
  throw new Error(`Unknown source type: ${params}`)
}
