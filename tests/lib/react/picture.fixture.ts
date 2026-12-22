import { page } from 'vite-plus/test/browser'

/** The colours in the corners of a picture as it is on screen, clockwise from the top left. */
export type Corners = readonly [string, string, string, string]

/** As picture-wide.mkv (16:9) and picture-tall.mkv (9:16) have them. */
export const FILE: Corners = ['red', 'lime', 'blue', 'yellow']

/** What a quarter turn clockwise does to a picture on screen, whatever was done to it before. */
export const turned = ([topLeft, topRight, bottomRight, bottomLeft]: Corners): Corners => [bottomLeft, topLeft, topRight, bottomRight]
/** And swapping left and right. */
export const mirrored = ([topLeft, topRight, bottomRight, bottomLeft]: Corners): Corners => [topRight, topLeft, bottomLeft, bottomRight]

const NAMES: Record<string, string> = {
  '100': 'red', '010': 'lime', '001': 'blue', '110': 'yellow', '011': 'cyan', '101': 'magenta', '000': 'black', '111': 'white',
}
/** The nearest of these, however dim, as ambient light is. */
export const nameOf = ([r, g, b]: Iterable<number>) => {
  const rgb = [r!, g!, b!]
  return NAMES[rgb.map((value) => Number(value > Math.max(40, Math.max(...rgb) / 2))).join('')]!
}

export type Photo = { width: number, height: number, data: Uint8ClampedArray, at: (x: number, y: number) => string }

export const photoOf = (source: CanvasImageSource, width: number, height: number): Photo => {
  const context = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d', { willReadFrequently: true })!
  context.drawImage(source, 0, 0, width, height)
  const { data } = context.getImageData(0, 0, width, height)
  return { width, height, data, at: (x, y) => nameOf(data.subarray((y * width + x) * 4)) }
}

/** What the browser really shows, which no element can be asked for: a CSS transform changes nothing in its frames. */
export const photograph = async (element: Element) => {
  const png = await page.screenshot({ element, save: false })
  const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob())
  return photoOf(bitmap, bitmap.width, bitmap.height)
}

/**
 * Where a photo of a player is not what it should be: a picture of that shape (width over height, as on screen) with
 * those corners, whole in the middle of black, or with `fill` over everything.
 */
export const mistakes = ({ width, height, at }: Photo, corners: Corners, shape: number, fill = false) => {
  const across = (fill ? Math.max : Math.min)(width, height * shape) / 2
  const down = across / shape
  const wrong: string[] = []
  for (let y = 4; y < height; y += 8) {
    for (let x = 4; x < width; x += 8) {
      const [dx, dy] = [x - width / 2, y - height / 2]
      // the colours of a small picture run into each other where they meet
      if (Math.min(Math.abs(dx), Math.abs(dy)) < 16 || Math.min(Math.abs(Math.abs(dx) - across), Math.abs(Math.abs(dy) - down)) < 2) continue
      const inside = Math.abs(dx) < across && Math.abs(dy) < down
      const expected = !inside ? 'black' : dy < 0 ? corners[dx < 0 ? 0 : 1] : corners[dx < 0 ? 3 : 2]
      if (at(x, y) !== expected) wrong.push(`${at(x, y)} and not ${expected} at ${x}, ${y}`)
    }
  }
  return wrong.slice(0, 4)
}

/** Paints `corners` over the whole of a canvas. */
export const paintCorners = (canvas: HTMLCanvasElement, corners: Corners) => {
  const context = canvas.getContext('2d')!
  const [width, height] = [canvas.width / 2, canvas.height / 2]
  for (const [corner, x, y] of [[0, 0, 0], [1, 1, 0], [2, 1, 1], [3, 0, 1]] as const) {
    context.fillStyle = corners[corner]
    context.fillRect(x * width, y * height, width, height)
  }
}

/** A playing `<video>` of `corners` with no file behind it, as a page that owns its video has one. */
export const cornersVideo = async (width: number, height: number, corners = FILE) => {
  const canvas = Object.assign(document.createElement('canvas'), { width, height })
  paintCorners(canvas, corners)
  // a stream has a frame for each paint
  const timer = setInterval(() => paintCorners(canvas, corners), 40)
  const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, srcObject: canvas.captureStream() })
  await video.play()
  return { video, stop: () => clearInterval(timer) }
}
