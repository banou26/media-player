import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

// The generated 30 s test pattern repeats on either side of the seek destination.
export async function testStream(page, hold) {
  const host = 'https://fixtures.example.test/'
  const folder = join(process.cwd(), 'public/stream')
  const list = await readFile(join(folder, 'index.m3u8'), 'utf8')
  const header = list.slice(0, list.indexOf('#EXTINF:'))
  const body = list.slice(header.length, list.indexOf('#EXT-X-ENDLIST'))
  const blocks = Array.from({ length: 12 }, (_, i) => body.replace(/^(\d+\.ts)$/gm, i + '/$1'))
  const replay = header + blocks.join('#EXT-X-DISCONTINUITY\n') + '#EXT-X-ENDLIST\n'
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'cache-control': 'no-store' }
  let offline = false, refused = 0
  const gate = Promise.withResolvers()
  await page.route(host + '**', async route => {
    const file = route.request().url().slice(host.length)
    if (hold === file) await gate.promise
    if (offline) {
      refused++
      return route.abort('internetdisconnected')
    }
    if (file === 'index.m3u8') return route.fulfill({ status: 200, headers, contentType: 'application/vnd.apple.mpegurl', body: replay })
    const hit = /^\d+\/(\d+\.ts)$/.exec(file)
    if (!hit) return route.fulfill({ status: 404, headers })
    return route.fulfill({ status: 200, headers, contentType: 'video/mp2t', path: join(folder, hit[1]) })
  })
  return { url: host + 'index.m3u8', cut: on => { offline = on; gate.resolve() }, refused: () => refused }
}
