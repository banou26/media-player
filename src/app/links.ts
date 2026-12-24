import type { RemuxerInput } from '@banou/media-player'

import { inputToRemuxerInput } from '@banou/media-player'

import { isBusy, refusal } from '../lib/utils/source'
import { isPlayable } from './files'
import { isPlaylist, isStream } from './playlists'

const PATIENCE_MS = 20_000

/** What a server answers at an address, without a status where no page may read it, and nothing where it does not. */
export const ask = (url: string) => {
  const signal = AbortSignal.timeout(PATIENCE_MS)
  const head = (mode: RequestMode) => fetch(url, { method: 'HEAD', mode, cache: 'no-store', signal })
  return head('cors').catch(() => head('no-cors')).catch(() => undefined)
}

/** Whether it is the network that is away, and not one server. FKN answers for the packaged app without a network. */
export const isOffline = async () =>
  !navigator.onLine || (import.meta.env.MODE !== 'package' && !await ask(import.meta.env.BASE_URL))

/** A rest before the next try. It ends early once the browser is online again. */
export const rest = (seconds: number) => new Promise<void>(resolve => {
  const done = () => {
    clearTimeout(timer)
    window.removeEventListener('online', done)
    resolve()
  }
  const timer = setTimeout(done, seconds * 1000)
  window.addEventListener('online', done)
})

/** What is behind a link. Without a source, a film is left to the browser's own player. */
type Found = { kind: 'film' | 'sound' | 'stream' | 'list' | 'page', source?: RemuxerInput }

const beginning = async (response: Response) => {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let text = ''
  while (text.length < 1024) {
    const { done, value } = await reader.read()
    if (done) break
    text += decoder.decode(value, { stream: true })
  }
  // a server without ranges sends the whole file, and a radio does not end
  void reader.cancel()
  return text
}

const read = async (url: string, name: string, signal: AbortSignal): Promise<Found> => {
  const response = await fetch(url, { headers: { Range: 'bytes=0-1023' }, signal })
  const text = await beginning(response)
  if (!response.ok) throw refusal(response)
  // where a link that has expired often leads. Named like a list, it keeps Safari's own player waiting without an error.
  if (/^\s*<(!doctype html|html)/i.test(text)) return { kind: 'page' }
  const type = response.headers.get('content-type') ?? ''
  const { pathname } = new URL(url)
  const listed = /mpegurl/i.test(type) || isPlaylist(pathname)
  if (text.startsWith('#EXTM3U') || (listed && !/^\s*</.test(text))) return { kind: /^#EXT-X-/m.test(text) ? 'stream' : 'list' }
  if (type.startsWith('audio/') && !isPlayable(pathname)) return { kind: 'sound' }
  if (response.status !== 206) return { kind: 'film' }
  let length = Number(response.headers.get('content-range')?.split('/')[1])
  if (!length) {
    // servers can hide that header from other sites
    const head = await fetch(url, { method: 'HEAD', signal })
    length = head.ok ? Number(head.headers.get('content-length')) : 0
  }
  return { kind: 'film', source: length > 0 ? await inputToRemuxerInput({ url, name, length }) : undefined }
}

/**
 * What a link leads to, from its first bytes, or from its name where its server lets no page read them. As long as there
 * is no network, and for a minute where its server is busy, it asks `wait` for some seconds before it tries again.
 */
export const lookAt = async (url: string, name: string, wait: (seconds: number) => Promise<void>): Promise<Found> => {
  let refusals = 0
  while (true) {
    const patience = AbortSignal.timeout(PATIENCE_MS)
    try {
      return await read(url, name, patience)
    } catch (cause) {
      // the error does not tell: WebKit 26.5 names it AbortError
      const silent = patience.aborted
      if (isBusy(cause)) {
        if (refusals > 5) throw cause
        await wait(2 ** refusals++)
      } else if (await isOffline()) await wait(5)
      else if (silent) throw cause
      else return { kind: isStream(url) ? 'stream' : isPlaylist(url.replace(/[?#].*/, '')) ? 'list' : 'film' }
    }
  }
}
