import { hasVideoFrame, softwareSurfaces, videoSize } from './video-surface'

/** How a viewer has the picture of a video shown. */
export type Picture = {
  /** How far it is turned clockwise on screen, in degrees: 0, 90, 180 or 270. */
  turn: number
  mirror: boolean
  /** True covers the player, which cuts off what does not fit. False shows all of it. */
  fill: boolean
}

type Size = { width: number, height: number }

/** The videos whose picture is not shown straight. What draws their frames itself looks here on every paint. */
export const pictures = new WeakMap<HTMLVideoElement, Picture>()

/**
 * Dispatched on a video once its picture is shown another way. Not a `resize`, which stands for a picture of another
 * size: FlyHigh starts over on one, and an embedder hears it.
 */
export const pictureChange = 'picturechange'

/** How much larger than its own size a picture is that shows whole in `box`, or with `fill` covers it. */
export const scaleIn = (box: Size, size: Size, fill = false) =>
  Math[fill ? 'max' : 'min'](box.width / size.width, box.height / size.height)

/** The size of the picture as it is shown, which is on its side after a quarter turn. */
export const shownSize = (video: HTMLVideoElement, picture = pictures.get(video)) => {
  const { width, height } = videoSize(video)
  return picture && picture.turn % 180 ? { width: height, height: width } : { width, height }
}

/** The CSS transform that shows the picture in the video's box, where `object-fit: contain` fits it as the file has it. */
export const pictureTransform = (video: HTMLVideoElement, picture: Picture) => {
  const box = { width: video.clientWidth, height: video.clientHeight }
  const scale = scaleIn(box, shownSize(video, picture), picture.fill) / scaleIn(box, videoSize(video))
  return `rotate(${picture.turn}deg) scale(${picture.mirror ? -scale : scale}, ${scale})`
}

/** Draws the video's frame into a canvas as the player shows it in its own box. Without one, the last one stays. */
export const drawPicture = (context: CanvasRenderingContext2D, video: HTMLVideoElement) => {
  const { canvas } = context
  const frame = softwareSurfaces.get(video) ?? video
  const picture = pictures.get(video)
  if (!picture) return context.drawImage(frame, 0, 0, canvas.width, canvas.height)
  if (!hasVideoFrame(video)) return
  const { width, height } = videoSize(video)
  const scale = scaleIn(canvas, shownSize(video, picture), picture.fill)
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.translate(canvas.width / 2, canvas.height / 2)
  context.rotate(picture.turn * Math.PI / 180)
  context.scale(picture.mirror ? -scale : scale, scale)
  context.drawImage(frame, -width / 2, -height / 2, width, height)
  context.resetTransform()
}
