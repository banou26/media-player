/// <reference types="node" />
import { createServer } from 'vite-plus'
import { expect, it } from 'vite-plus/test'

it('serves the same licence list in development without writing a site build', async () => {
  const server = await createServer({
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
  })
  try {
    await server.listen()
    const response = await fetch(new URL('licenses/all.txt', server.resolvedUrls!.local[0]))
    expect(response.headers.get('content-type')).toContain('text/plain')
    const list = await response.text()
    expect(list).toContain('lfa-ponyfill')
    expect(list).not.toContain('rvfc-polyfill')
  } finally { await server.close() }
}, 30_000)
