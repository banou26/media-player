import type { VideoLayer } from '../react/components/video-layer'

import { buildDebandShaders } from './shader'

/** By default, one pass over 16 source pixels, with a threshold of 32/4096 and grain of +/-4/1024. */
export type DebandOptions = { iterations?: number, threshold?: number, range?: number, grain?: number }

const bounded = (value: number | undefined, fallback: number, max: number) =>
  value !== undefined && Number.isFinite(value) ? Math.max(0, Math.min(value, max)) : fallback

type Card = { gl: WebGLRenderingContext | WebGL2RenderingContext, webgl2: boolean }

const context = (canvas: HTMLCanvasElement): Card | undefined => {
  const attributes = { alpha: false, antialias: false, preserveDrawingBuffer: true }
  for (const webgl2 of [true, false]) {
    try {
      const gl = (webgl2 ? canvas.getContext('webgl2', attributes) : canvas.getContext('webgl', attributes)) as WebGL2RenderingContext | WebGLRenderingContext | null
      if (gl) return { gl, webgl2 }
    } catch { /* A browser can refuse a context by throwing. */ }
  }
}

const debandCache = new WeakMap<object, boolean>()

export const canDeband = (): boolean => {
  try {
    const doc = document
    const cached = debandCache.get(doc)
    if (cached !== undefined) return cached
    const card = context(doc.createElement('canvas'))
    card?.gl.getExtension?.('WEBGL_lose_context')?.loseContext()
    const supported = !!card
    debandCache.set(doc, supported)
    return supported
  } catch {
    return false
  }
}

const renderer = ({ gl, webgl2 }: Card, options: DebandOptions) => {
  const program = gl.createProgram(), buffer = gl.createBuffer(), texture = gl.createTexture()
  const destroy = () => {
    gl.useProgram(null)
    gl.deleteTexture(texture)
    gl.deleteBuffer(buffer)
    gl.deleteProgram(program)
  }
  if (!program || !buffer || !texture) {
    destroy()
    return
  }
  const attach = (type: number, source: string) => {
    const shader = gl.createShader(type)
    if (!shader) return
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  const { vertex, fragment } = buildDebandShaders(webgl2)
  attach(gl.VERTEX_SHADER, vertex)
  attach(gl.FRAGMENT_SHADER, fragment)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    destroy()
    return
  }
  gl.useProgram(program)

  const position = gl.getAttribLocation(program, 'position')
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(position)
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

  const uniform = (name: string) => gl.getUniformLocation(program, name)
  const pixel = uniform('pixel')
  gl.uniform1i(uniform('iterations'), Math.floor(bounded(options.iterations, 1, 4)))
  gl.uniform1f(uniform('threshold'), bounded(options.threshold, 32, 255) / 4096)
  gl.uniform1f(uniform('range'), bounded(options.range, 16, 64))
  gl.uniform1f(uniform('grain'), bounded(options.grain, 4, 64) / 1024)

  const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE)
  const limit = Math.min(4096, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE))
  const draw = (video: HTMLVideoElement, canvas: HTMLCanvasElement) => {
    const w = video.videoWidth, h = video.videoHeight
    if (!(w > 0 && h > 0 && w <= maxTexture && h <= maxTexture)) return false
    const scale = Math.min(1, limit / Math.max(w, h))
    const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale))
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.uniform2f(pixel, 1 / w, 1 / h)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return gl.getError() === gl.NO_ERROR && !gl.isContextLost()
  }
  return { draw, destroy }
}

export const createDebandLayer = (options: DebandOptions = {}): VideoLayer => ({ video, canvas }) => {
  canvas.hidden = true
  const card = context(canvas)
  if (!card) return { onOutput: () => {}, destroy: () => {} }

  const page = video.ownerDocument
  const lifetime = new AbortController()
  const { signal } = lifetime
  let active = renderer(card, options)
  let callback: number | undefined

  const stop = () => {
    canvas.hidden = true
    if (callback !== undefined) video.cancelVideoFrameCallback?.(callback)
    callback = undefined
  }
  const follow = () => {
    callback = undefined
    present()
  }
  const present = () => {
    if (signal.aborted) return
    if (!active || page.hidden) return stop()
    callback ??= video.requestVideoFrameCallback?.(follow)
    try {
      canvas.hidden = video.readyState < 2 || !active.draw(video, canvas)
    } catch {
      // A video can be ready to play but refuse a texture upload.
      canvas.hidden = true
    }
  }
  const close = () => {
    stop()
    active?.destroy()
    active = undefined
  }
  const destroy = () => {
    if (signal.aborted) return
    lifetime.abort()
    close()
    if (!card.gl.isContextLost()) card.gl.getExtension?.('WEBGL_lose_context')?.loseContext()
  }

  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault()
    close()
  }, { signal })
  canvas.addEventListener('webglcontextrestored', () => {
    active ??= renderer(card, options)
    present()
  }, { signal })
  for (const type of ['loadeddata', 'seeked', 'resize', 'pause']) video.addEventListener(type, present, { signal })
  video.addEventListener('timeupdate', () => {
    if (video.paused || callback === undefined) present()
  }, { signal })
  video.addEventListener('emptied', stop, { signal })
  page.addEventListener('visibilitychange', present, { signal })
  present()
  return { onOutput: () => {}, destroy }
}

export const attachDeband: VideoLayer = createDebandLayer()
