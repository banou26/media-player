import { createServer } from 'node:http'
import { readFileSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { webkit } from 'playwright'
execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=24:duration=8', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', '/tmp/film.mp4'])
const film = readFileSync('/tmp/film.mp4')
const server = createServer((request, response) => {
  if (!request.url.includes('film')) return response.writeHead(200, { 'content-type': 'text/html' }).end('<video src="/film.mp4" controls></video><p>x')
  const [, from, to] = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? 'bytes=0-') ?? []
  const end = to ? Math.min(+to, film.length - 1) : film.length - 1
  response.writeHead(206, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': end - from + 1, 'content-range': `bytes ${from}-${end}/${film.length}` }).end(film.subarray(+from, end + 1))
}).listen(0)
await new Promise(done => server.on('listening', done))
const browser = await webkit.launch()
for (const muted of [true, false]) {
  const page = await browser.newPage()
  page.on('console', message => console.log('  page:', message.text()))
  await page.goto(`http://localhost:${server.address().port}/`)
  await page.click('p')
  await page.evaluate(muted => { const video = document.querySelector('video'); video.muted = muted; video.play().then(() => console.log('play answered'), error => console.log('play refused ' + error)) }, muted)
  await page.waitForTimeout(4000)
  console.log(muted ? 'muted  ' : 'audible', JSON.stringify(await page.evaluate(() => { const v = document.querySelector('video'); return { time: v.currentTime, paused: v.paused, ready: v.readyState, error: v.error?.message } })))
  console.log('  sound', JSON.stringify(await Promise.race([page.evaluate(async () => { const c = new AudioContext(); const from = performance.now(); await Promise.race([c.resume(), new Promise(r => setTimeout(r, 2000))]); await new Promise(r => setTimeout(r, 1000)); return { state: c.state, time: c.currentTime, waited: performance.now() - from } }), new Promise(r => setTimeout(() => r('no answer'), 6000))])))
}
await browser.close(); server.close()
