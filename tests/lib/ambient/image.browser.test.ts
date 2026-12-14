import { expect, it, vi } from 'vite-plus/test'

import { drawAmbientImage } from '../../../src/lib/ambient'

const loaded = async (url: string) => {
  const image = new Image()
  image.src = url
  await image.decode()
  return image
}

const pixel = (canvas: HTMLCanvasElement) =>
  [...canvas.getContext('2d')!.getImageData(0, 0, 1, 1).data]

it('fits the whole image inside custom limits and replaces the last sample even at the same size', async () => {
  const source = document.createElement('canvas')
  source.width = 120
  source.height = 200
  const transparent = await loaded(source.toDataURL())
  const ctx = source.getContext('2d')!
  ctx.fillStyle = 'red'
  ctx.fillRect(0, 0, 120, 200)
  const red = await loaded(source.toDataURL())

  const canvas = document.createElement('canvas')
  const limits = { maxWidth: 80, maxHeight: 40 }
  expect(drawAmbientImage(red, canvas, limits)).toBe(true)
  expect([canvas.width, canvas.height]).toEqual([24, 40])
  expect(pixel(canvas)).toEqual([255, 0, 0, 255])
  expect(drawAmbientImage(transparent, canvas, limits)).toBe(true)
  expect(pixel(canvas)).toEqual([0, 0, 0, 0])
})

it('paints the first frame of an animated image once without scheduling more draws', async () => {
  // Two 1 by 1 frames, red for 50 ms then green. Keep it on screen so it can advance.
  const image = await loaded('data:image/gif;base64,R0lGODlhAQABAIAAAP8AAAD/ACH5BAAFAAAALAAAAAABAAEAAAICRAEAIfkEAGQAAAAsAAAAAAEAAQAAAgJMAQA7')
  document.body.append(image)
  const canvas = document.createElement('canvas')
  const draw = vi.spyOn(canvas.getContext('2d')!, 'drawImage')
  try {
    expect(drawAmbientImage(image, canvas)).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 180))
    expect(draw).toHaveBeenCalledTimes(1)
    expect(pixel(canvas)).toEqual([255, 0, 0, 255])
    expect(drawAmbientImage(image, canvas)).toBe(true)
    expect(pixel(canvas)).toEqual([255, 0, 0, 255])
  } finally {
    draw.mockRestore()
    image.remove()
  }
})
