/// <reference types="node" />
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { Page } from 'playwright'

import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { afterAll, beforeAll, expect } from 'vite-plus/test'

import { fixture, wave } from './app.fixture'

export type Handler = (request: IncomingMessage, response: ServerResponse, name: string) => void

export const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range' }
export const types: Record<string, string> = {
  mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', wav: 'audio/wav', wma: 'audio/x-ms-wma', ts: 'video/mp2t', m3u8: 'application/vnd.apple.mpegurl',
}
export const song = wave({}, 96_000 * 60, 96_000)
export const contents = (name: string) => name === 'song.wav' ? song : readFileSync(fixture(name))

/** Gives a file as an ordinary server does. */
export const give = (request: IncomingMessage, response: ServerResponse, body: Buffer, headers: Record<string, string>) => {
  const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '') ?? []
  const start = Number(from ?? 0)
  const end = Math.min(Number(to || body.length - 1), body.length - 1)
  response.writeHead(from ? 206 : 200, {
    'accept-ranges': 'bytes', 'content-length': end - start + 1, ...from && { 'content-range': `bytes ${start}-${end}/${body.length}` }, ...headers,
  })
  response.end(request.method === 'HEAD' ? undefined : body.subarray(start, end + 1))
}
export const file: Handler = (request, response, name) =>
  give(request, response, contents(name), { ...cors, 'content-type': types[name.split('.').at(-1)!] })

/** Gives a file without leave for a page to read it, so that the browser's own player gets it. */
const closed: Handler = (request, response, name) => give(request, response, contents(name), { 'content-type': types[name.split('.').at(-1)!] })

export const handlers: Record<string, Handler> = { file, closed }
let server: Server
export let host: string
beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.method === 'OPTIONS') return response.writeHead(204, { ...cors, 'access-control-allow-headers': 'range' }).end()
    const [, mode, ...path] = new URL(request.url!, 'http://localhost').pathname.split('/')
    const handler = handlers[mode]
    if (handler) handler(request, response, path.join('/'))
    else response.writeHead(404, cors).end()
  })
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  host = 'http://127.0.0.1:' + (server.address() as { port: number }).port
})
afterAll(() => {
  server.closeAllConnections()
  server.close()
})

export const list = (lines: string[]) => ['#EXTM3U', ...lines].join('\n') + '\n'

export const openLink = (page: Page, path: string) => page.evaluate(url => {
  const clipboardData = new DataTransfer()
  clipboardData.setData('text', url)
  const event = new ClipboardEvent('paste', { bubbles: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })
  document.dispatchEvent(event)
}, new URL(path, host).href)
export const time = (page: Page) => page.evaluate(() => document.querySelector<HTMLMediaElement>('.stage video, .stage audio')?.currentTime ?? 0)
export const reaches = (page: Page, seconds: number) => expect.poll(() => time(page), { timeout: 20_000 }).toBeGreaterThan(seconds)
export const alerts = (page: Page, timeout = 10_000) => expect.poll(() => page.locator('.stage [role=alert]').allTextContents(), { timeout })
/** Lets the page rest between two tries for a twentieth of the time. */
export const hurry = (page: Page) => page.evaluate(() => {
  const { setTimeout } = window
  Object.assign(window, { setTimeout: (act: () => void, ms = 0) => setTimeout(act, ms > 900 ? ms / 20 : ms) })
})
export const lost = 'No connection. Trying again.'
export const refused = 'Could not play this source. Try another file or link.'

/** Takes so many requests of a kind in five seconds, those it refuses among them, as many servers do. */
export const strict = (most: number, counts = (_name: string) => true) => {
  const asked: number[] = []
  let refused = 0
  const handler: Handler = (request, response, name) => {
    if (!counts(name)) return file(request, response, name)
    const now = Date.now()
    asked.push(now)
    if (asked.filter(at => at > now - 5_000).length <= most) return file(request, response, name)
    refused++
    response.writeHead(429, cors).end()
  }
  return { handler, refused: () => refused }
}
