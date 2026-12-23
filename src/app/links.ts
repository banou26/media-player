import type { RemuxerInput } from '@banou/media-player'

import { inputToRemuxerInput } from '@banou/media-player'

import { isPlayable } from './files'
import { isPlaylist, isStream } from './playlists'

const PATIENCE_MS = 20_000

/** Whether anything answers at an address, also one that no page may read. */
export const answers = (url: string) =>
  fetch(url, { method: 'HEAD', mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(PATIENCE_MS) }).then(() => true, () => false)

/** Whether it is the network that is away, and not one server. FKN answers for the packaged app without a network. */
export const isOffline = async () =>
  !navigator.onLine || (import.meta.env.MODE !== 'package' && !await answers(import.meta.env.BASE_URL))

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
  if (!response.ok) throw new Error('HTTP ' + response.status)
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
 * is no network it asks `offline`, which resolves when to try again.
 */
export const lookAt = async (url: string, name: string, offline: () => Promise<void>): Promise<Found> => {
  while (true) {
    const patience = AbortSignal.timeout(PATIENCE_MS)
    try {
      return await read(url, name, patience)
    } catch (cause) {
      // the error does not tell: WebKit 26.5 names it AbortError
      const silent = patience.aborted
      if (await isOffline()) await offline()
      else if (silent) throw cause
      else return { kind: isStream(url) ? 'stream' : isPlaylist(url.replace(/[?#].*/, '')) ? 'list' : 'film' }
    }
  }
}
