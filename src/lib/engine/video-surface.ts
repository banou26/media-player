// The element stays the transport for video.js, MSE and remote control. Only
// the source of pixels changes. Resolve it per paint across track rebuilds.
export const softwareSurfaces = new WeakMap<object, HTMLCanvasElement>()
export const softwareFrame = 'softwareframe'
/** Whether the next picture that the player draws for a video is late. The element cannot know, for it has only the sound. */
export const latePictures = new WeakMap<object, () => boolean>()

export const videoSize = (video: { videoWidth?: number, videoHeight?: number }) => {
  const canvas = softwareSurfaces.get(video)
  return {
    width: canvas?.width ?? video.videoWidth ?? 0,
    height: canvas?.height ?? video.videoHeight ?? 0,
  }
}

/**
 * How far the player turns the picture of a video, in degrees clockwise, because its file asks for it. Only where nothing
 * else does: Safari with Media Source Extensions, and the canvas of a software decoder.
 */
export const fileTurns = new WeakMap<object, number>()

/** The size of the picture the right way up, as the browsers tell it that turn it themselves. */
export const uprightSize = (video: { videoWidth?: number, videoHeight?: number }) => {
  const { width, height } = videoSize(video)
  return (fileTurns.get(video) ?? 0) % 180 ? { width: height, height: width } : { width, height }
}

export const hasVideoFrame = (video: HTMLVideoElement) => {
  const canvas = softwareSurfaces.get(video)
  return canvas ? !canvas.hidden : video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0
}
