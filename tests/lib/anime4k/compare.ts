import { restoreM, restoreS, upscaleM, upscaleS } from '../../../src/lib/anime4k/networks'
import { createRenderer } from '../../../src/lib/anime4k/renderer'

const NETWORKS = { full: [restoreM, upscaleM], light: [restoreS, upscaleS] } as const

const pixels = async (name: string) => {
  const bitmap = await createImageBitmap(await (await fetch(`/tests/fixtures/anime4k/${name}.png`)).blob())
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!
  context.drawImage(bitmap, 0, 0)
  return context.getImageData(0, 0, bitmap.width, bitmap.height)
}

// the renderer's input holds half floats
const half = (value: number) => {
  if (!value) return 0
  const exponent = Math.floor(Math.log2(value))
  return (exponent + 15) << 10 | Math.round((value / 2 ** exponent - 1) * 1024)
}

/** What the shaders make of the picture, against what mpv made of it with the original ones, in steps of 255. */
export const compare = async (quality: 'full' | 'light') => {
  const [picture, expected] = await Promise.all([pixels('picture'), pixels(quality)])
  const { width, height } = picture
  // the first answer in a new headless Chromium can be null
  const adapter = await navigator.gpu.requestAdapter() ?? await navigator.gpu.requestAdapter()
  const device = await adapter!.requestDevice()
  const renderer = await createRenderer(device, width, height, ...NETWORKS[quality], 'rgba8unorm')
  // As numbers rather than through a video, so that no conversion of colours comes in between.
  device.queue.writeTexture({ texture: renderer.picture }, Uint16Array.from(picture.data, value => half(value / 255)), { bytesPerRow: width * 8 }, [width, height])
  const bytesPerRow = width * 8
  const output = device.createTexture({ size: [width * 2, height * 2], format: 'rgba8unorm', usage: 16 | 1 })
  const buffer = device.createBuffer({ size: bytesPerRow * height * 2, usage: 8 | 1 })
  const encoder = device.createCommandEncoder()
  renderer.draw(encoder, output.createView())
  encoder.copyTextureToBuffer({ texture: output }, { buffer, bytesPerRow }, [width * 2, height * 2])
  device.queue.submit([encoder.finish()])
  await buffer.mapAsync(1)
  const made = new Uint8Array(buffer.getMappedRange())
  let largest = 0, sum = 0, squares = 0, count = 0
  made.forEach((value, i) => {
    if (i % 4 === 3) return
    const off = Math.abs(value - expected.data[i]!)
    largest = Math.max(largest, off)
    sum += off
    squares += off * off
    count++
  })
  device.destroy()
  return { largest, mean: sum / count, psnr: 10 * Math.log10(255 ** 2 / (squares / count)) }
}
