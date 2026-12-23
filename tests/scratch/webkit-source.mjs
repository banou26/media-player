// webkit-source.mjs <url>: whom event.source names, by how the frame calls parent.postMessage
import { chromium, firefox, webkit } from 'playwright'

for (const [name, engine] of Object.entries({ webkit, chromium, firefox })) {
  if (process.env.ONLY && process.env.ONLY !== name) continue
  const browser = await engine.launch({ headless: true })
  const page = await browser.newPage()
  await page.goto(process.argv[2])
  console.log(name, await page.evaluate(async () => {
    const seen = {}
    const frame = document.createElement('iframe')
    addEventListener('message', event => {
      seen[event.data] = event.source === frame.contentWindow ? 'the frame' : event.source === window ? 'THE RECEIVER ITSELF' : String(event.source)
    })
    frame.srcdoc = `<script type="module">
      const tail = text => parent.postMessage(text, '*')
      const kept = text => { parent.postMessage(text, '*') }
      const returned = text => { return parent.postMessage(text, '*') }
      const port = new MessageChannel()
      tail('strict, tail call, while the module runs')
      setTimeout(() => tail('strict, tail call out of a tail call, in a timer'))
      setTimeout(() => { tail('strict, tail call out of a block, in a timer') })
      setTimeout(() => kept('strict, no tail call, in a timer'))
      setTimeout(() => { returned('strict, returned, out of a block, in a timer') })
      setTimeout(() => returned('strict, returned, out of a tail call, in a timer'))
      setTimeout(tail, 0, 'strict, tail call as the timer itself')
      Promise.resolve('strict, tail call as a promise callback').then(tail)
      Promise.resolve().then(() => { tail('strict, tail call out of a block in a promise callback') })
      ;(async () => { await null; tail('strict, tail call in an async function after an await') })()
      ;(async () => { await null; return tail('strict, returned by an async function after an await') })()
      setTimeout(parent.postMessage.bind(parent), 0, 'the bound function itself in a timer', '*')
      port.port1.onmessage = ({ data }) => tail(data)
      port.port2.postMessage('strict, tail call in a port message handler')
      class Sender { #to = parent; send(text) { return this.#to.postMessage(text, '*') } }
      const sender = new Sender()
      setTimeout(() => sender.send('strict, a method that returns the call, in a timer'))
    </script><script>
      const loose = text => parent.postMessage(text, '*')
      setTimeout(() => loose('sloppy, concise arrow in a timer'))
    </script>`
    document.body.append(frame)
    await new Promise(resolve => setTimeout(resolve, 2000))
    return '\n  ' + Object.entries(seen).map(([how, who]) => `${who.padEnd(20)} ${how}`).join('\n  ')
  }))
  await browser.close()
}
