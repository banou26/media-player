import { playerAssets } from '../../../src/asset-urls'

/** The worker of a decoder that takes this many ms longer for each packet. It looks at the clock once at first, then before and after each. */
export const slowDecoder = (ms: number) => URL.createObjectURL(new Blob([`
  const now = performance.now.bind(performance)
  let looks = 0
  addEventListener('message', () => { looks = 0 })
  performance.now = () => {
    const end = ++looks > 1 && looks % 2 ? now() + ${ms} : 0
    while (now() < end);
    return now()
  }
  await import('${new URL(playerAssets.libavWorkerUrl, location.href)}')
`], { type: 'text/javascript' }))
