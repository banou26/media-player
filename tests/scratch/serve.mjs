// serve.mjs <folder> <port>: the built site as Cloudflare serves it, with ranges and the page itself for what it does not have
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'

const [, , root, port] = process.argv
const kept = new Set([...readFileSync(join(root, '_headers'), 'utf8').matchAll(/^\/\S+/gm)].map(([path]) => path))
const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.wav': 'audio/wav', '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t',
}
createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
  let file = join(root, normalize(path))
  if (path === '/' || !existsSync(file) || !statSync(file).isFile()) file = join(root, 'index.html')
  const { size, mtimeMs } = statSync(file)
  const etag = `"${size}-${Math.round(mtimeMs)}"`
  const headers = {
    'content-type': types[extname(file)] ?? 'application/octet-stream', 'accept-ranges': 'bytes', etag, 'access-control-allow-origin': '*',
    'cache-control': kept.has(path) ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate',
  }
  if (request.headers['if-none-match'] === etag) return void response.writeHead(304, headers).end()
  const range = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? '')
  const start = range ? +range[1] : 0, end = range?.[2] ? Math.min(+range[2], size - 1) : size - 1
  if (range && start >= size) return void response.writeHead(416, { 'content-range': `bytes */${size}` }).end()
  response.writeHead(range ? 206 : 200, { ...headers, 'content-length': end - start + 1, ...range && { 'content-range': `bytes ${start}-${end}/${size}` } })
  if (request.method === 'HEAD') return void response.end()
  const stream = createReadStream(file, { start, end })
  response.on('close', () => stream.destroy())
  stream.pipe(response)
}).listen(+port, '127.0.0.1')
