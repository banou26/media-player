/** Backing pixel limits for one ambient image. The host sizes and filters the canvas with CSS. */
export type AmbientImageOptions = {
  /** Maximum sample width in pixels. Defaults to 160. */
  maxWidth?: number
  /** Maximum sample height in pixels. Defaults to 1024. */
  maxHeight?: number
}

/**
 * Paint a loaded image once, fitting its natural dimensions inside the limits without enlargement.
 * Animated images use the browser's default frame. No image request, pixel read or update loop is
 * started. A cross-origin image may make the destination display-only until the next canvas reset.
 * Returns false for an unloaded image, invalid limits or an unavailable canvas. Hide that layer
 * until the next successful draw.
 */
export const drawAmbientImage = (
  image: HTMLImageElement,
  canvas: HTMLCanvasElement,
  { maxWidth = 160, maxHeight = 1024 }: AmbientImageOptions = {},
): boolean => {
  const { naturalWidth: width, naturalHeight: height } = image
  if (!image.complete || !width || !height) return false
  if (!Number.isSafeInteger(maxWidth) || maxWidth < 1 || !Number.isSafeInteger(maxHeight) || maxHeight < 1) return false

  const scale = Math.min(1, maxWidth / width, maxHeight / height)
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))
  try {
    const ctx = canvas.getContext('2d')
    if (!ctx || ctx.isContextLost?.()) return false
    // Reset even at the same size: transparent pixels must replace the last picture, and
    // clearRect alone would retain a previous cross-origin image's taint.
    canvas.width = w
    if (canvas.height !== h) canvas.height = h
    ctx.drawImage(image, 0, 0, w, h)
    return true
  } catch {
    // A canvas can be transferred or the source discarded between load and paint.
    return false
  }
}
