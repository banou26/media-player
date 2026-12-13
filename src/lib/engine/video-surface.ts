// The element stays the transport for video.js, MSE and remote control. Only
// the source of pixels changes. Resolve it per paint across track rebuilds.
export const softwareSurfaces = new WeakMap<object, HTMLCanvasElement>()
export const softwareFrame = 'softwareframe'

export const videoSize = (video: { videoWidth?: number, videoHeight?: number }) => {
  const canvas = softwareSurfaces.get(video)
  return {
    width: canvas?.width ?? video.videoWidth ?? 0,
    height: canvas?.height ?? video.videoHeight ?? 0,
  }
}

export const hasVideoFrame = (video: HTMLVideoElement) => {
  const canvas = softwareSurfaces.get(video)
  return canvas ? !canvas.hidden : video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0
}
