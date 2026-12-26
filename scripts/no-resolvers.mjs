import { readFileSync, writeFileSync } from 'node:fs'
for (const file of ['osra/build/index.js', 'libav-wasm/build/index.js', 'libav-wasm/build/worker.js']) {
  const text = readFileSync('node_modules/' + file, 'utf8')
  const next = text.replaceAll('Promise.withResolvers()', '(() => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } })()')
  console.log(file, text.length, next.length)
  writeFileSync('node_modules/' + file, next)
}
