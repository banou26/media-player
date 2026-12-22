import { restoreM, restoreS, upscaleM, upscaleS } from './networks'
import { createRenderer } from './renderer'

export type Quality = 'full' | 'light'
const NETWORKS = { full: [restoreM, upscaleM], light: [restoreS, upscaleS] } as const

/** Everything on the graphics card for a picture of one size, drawn onto `canvas` at twice that size. */
export const createEngine = async (canvas: HTMLCanvasElement, width: number, height: number, quality: Quality, signal: AbortSignal) => {
  // The browser's own choice of card: on a computer with two, a frame decoded on the other one can cost the device.
  const adapter = await navigator.gpu.requestAdapter()
  if (!adapter) throw new Error('No graphics card')
  const device = await adapter.requestDevice()
  try {
    signal.throwIfAborted()
    const format = navigator.gpu.getPreferredCanvasFormat()
    const context = canvas.getContext('webgpu') as unknown as GPUCanvasContext
    const renderer = await createRenderer(device, width, height, ...NETWORKS[quality], format)
    canvas.width = width * 2
    canvas.height = height * 2
    context.configure({ device, format, alphaMode: 'opaque' })
    return {
      width, height, lost: device.lost,
      /** Settles once the card is done with it, and rejects when it could not: a refused picture is drawn black, without a word. */
      draw: async (video: HTMLVideoElement) => {
        device.pushErrorScope('validation')
        // Copied rather than imported: on a Mac an imported frame comes out darker than the video it covers.
        device.queue.copyExternalImageToTexture({ source: video }, { texture: renderer.picture }, [width, height])
        const encoder = device.createCommandEncoder()
        renderer.draw(encoder, context.getCurrentTexture().createView())
        device.queue.submit([encoder.finish()])
        const [refused] = await Promise.all([device.popErrorScope(), device.queue.onSubmittedWorkDone()])
        if (refused) throw new Error(refused.message)
      },
      destroy: () => {
        renderer.destroy()
        device.destroy()
      },
    }
  } catch (cause) {
    device.destroy()
    throw cause
  }
}

export type Engine = Awaited<ReturnType<typeof createEngine>>
