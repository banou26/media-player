import type { MountPackage } from '../../../src/lib/embed'

import { expose } from 'osra'

/** What `packages.mount` does once FKN has allowed it: load the page, wait for it, hand it a port, meet over it. */
export const mountPage = (page: string): MountPackage => async (uri, { iframe, protocol, payload, signal }) => {
  const lifetime = new AbortController()
  const { promise: closed, resolve: end } = Promise.withResolvers<void>()
  signal.addEventListener('abort', () => { lifetime.abort(); end() }, { once: true })
  await new Promise<void>((resolve, reject) => {
    const ready = ({ source, data }: MessageEvent) => {
      if (source !== iframe.contentWindow || data?.type !== 'fkn-packages-ready') return
      window.removeEventListener('message', ready)
      resolve()
    }
    window.addEventListener('message', ready)
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    iframe.src = page
  })
  // a second page of the package in the frame ends the connection, as it does for the library
  window.addEventListener('message', ({ source, data }) => {
    if (source === iframe.contentWindow && data?.type === 'fkn-packages-ready') { lifetime.abort(); end() }
  }, { signal: lifetime.signal })
  const { port1: port, port2 } = new MessageChannel()
  iframe.contentWindow!.postMessage(
    { type: 'fkn-packages-port', from: location.origin, protocol, uri, name: '@banou/media-player', version: '' }, '*', [port2],
  )
  const refused = new Promise<never>((_, reject) => port.addEventListener('message', ({ data }) => {
    if (data?.type === 'fkn-packages-nack') reject(new Error(data.message))
  }))
  const remote = await Promise.race([
    expose(payload as never, { transport: port, key: 'fkn-packages-connection', unregisterSignal: lifetime.signal }), refused,
  ])
  return { remote, port, closed }
}
