// webkit-signals.mjs <url>: whether a deadline that is joined with another signal still comes, with and without garbage collections
import { chromium, firefox, webkit } from 'playwright'

for (const [name, engine] of Object.entries({ webkit, chromium, firefox })) {
  if (process.env.ONLY && process.env.ONLY !== name) continue
  const browser = await engine.launch({ headless: true })
  const page = await browser.newPage()
  await page.goto(process.argv[2])
  const run = (kind, busy) => page.evaluate(async ([kind, busy]) => {
    let fired = 0
    const count = 40
    const controllers = []
    for (let i = 0; i < count; i++) {
      const controller = new AbortController()
      if (kind.includes('held')) controllers.push(controller)
      const deadline = AbortSignal.timeout(1500)
      const signal = kind.startsWith('plain') ? deadline : AbortSignal.any([deadline, controller.signal])
      signal.addEventListener('abort', () => { fired++ }, { once: true })
    }
    const end = performance.now() + 4000
    while (performance.now() < end) {
      if (busy) for (let i = 0; i < 40; i++) new Uint8Array(1e6).fill(1)
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    return `${fired} of ${count}`
  }, [kind, busy])
  for (const kind of ['plain', 'joined', 'joined, controller held']) for (const busy of [false, true]) {
    console.log(name, `| ${kind} | ${busy ? 'much garbage' : 'idle'} |`, await run(kind, busy))
  }
  await browser.close()
}
