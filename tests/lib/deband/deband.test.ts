import { expect, it, vi } from 'vite-plus/test'

import { attachDeband, canDeband, createDebandLayer } from '../../../src/lib/deband'
import { buildDebandShaders, DEBAND_FRAGMENT_SHADER, DEBAND_VERTEX_SHADER } from '../../../src/lib/deband/shader'

it('builds the four taps and triangular dither for both shader languages', () => {
  expect(buildDebandShaders(false)).toEqual({ vertex: DEBAND_VERTEX_SHADER, fragment: DEBAND_FRAGMENT_SHADER })
  expect(DEBAND_VERTEX_SHADER).toContain('attribute vec2 position')
  expect(DEBAND_FRAGMENT_SHADER).toContain('texture2D(')
  const { vertex, fragment } = buildDebandShaders(true)
  expect(vertex).toContain('#version 300 es\nin vec2 position')
  expect(fragment).toContain('out vec4 result')
  expect(fragment).toContain('texture(')
  for (const source of [DEBAND_FRAGMENT_SHADER, fragment]) {
    for (const tap of ['at(d)', 'at(-d)', 'at(r)', 'at(-r)']) expect(source).toContain(tap)
    expect(source).toContain('noiseAt(p) - noiseAt(')
    expect(source).toContain('clamp(color + grain * dither, 0.0, 1.0)')
  }
})

it('handles missing DOM, denied contexts and WebGL1 alone', () => {
  try {
    expect(canDeband()).toBe(false)
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) })
    expect(canDeband()).toBe(false)
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => { throw new Error() } }) })
    expect(canDeband()).toBe(false)
    vi.stubGlobal('document', { createElement: () => ({ getContext: (name: string) => name === 'webgl' ? {} : null }) })
    expect(canDeband()).toBe(true)
  } finally {
    vi.unstubAllGlobals()
  }
})

const surface = (frames = true) => {
  const page = Object.assign(new EventTarget(), { hidden: false })
  let frame: (() => void) | undefined
  const video = Object.assign(new EventTarget(), {
    ownerDocument: page, paused: false, readyState: 2, videoWidth: 640, videoHeight: 360,
    requestVideoFrameCallback: frames ? (next: () => void) => {
      frame = () => {
        frame = undefined
        next()
      }
      return 0
    } : undefined,
    cancelVideoFrameCallback: () => { frame = undefined },
  })
  const uniforms: Record<string, number> = {}
  const set = (name: string, value: number) => { uniforms[name] = value }
  const noop = () => {}
  const make = () => ({})
  const gl = {
    createProgram: make, createBuffer: make, createTexture: make, createShader: make,
    shaderSource: noop, compileShader: noop, attachShader: noop, deleteShader: noop,
    linkProgram: noop, getProgramParameter: () => true, useProgram: noop,
    getAttribLocation: () => 0, bindBuffer: noop, bufferData: noop, enableVertexAttribArray: noop,
    vertexAttribPointer: noop, bindTexture: noop, texParameteri: noop, getParameter: () => 8192,
    getUniformLocation: (_: unknown, name: string) => name, uniform1i: set, uniform1f: set, uniform2f: noop,
    viewport: noop, texImage2D: noop, drawArrays: vi.fn(), getError: () => 0, NO_ERROR: 0, isContextLost: () => false,
    deleteTexture: vi.fn(), deleteBuffer: vi.fn(), deleteProgram: vi.fn(),
  }
  const canvas = Object.assign(new EventTarget(), { hidden: false, width: 0, height: 0, getContext: (): typeof gl | null => gl })
  const mount = (layer = attachDeband) => layer({ video, canvas } as unknown as Parameters<typeof attachDeband>[0])
  return { page, video, canvas, gl, uniforms, mount, get frame() { return frame } }
}

it('sets defaults and limits the work and strength of bad options', () => {
  const s = surface()
  s.mount().destroy()
  expect(s.uniforms).toEqual({ iterations: 1, threshold: 32 / 4096, range: 16, grain: 4 / 1024 })
  s.mount(createDebandLayer({ iterations: 99, threshold: -1, range: Infinity, grain: 999 })).destroy()
  expect(s.uniforms).toEqual({ iterations: 4, threshold: 0, range: 16, grain: 64 / 1024 })
})

it('stays hidden without a context and cleans up a failed link', () => {
  const { mount, canvas, gl } = surface()
  gl.getProgramParameter = () => false
  mount().destroy()
  expect(gl.deleteProgram).toHaveBeenCalledTimes(1)
  canvas.getContext = () => null
  mount().destroy()
  expect(canvas.hidden).toBe(true)
  expect(gl.drawArrays).toHaveBeenCalledTimes(0)
})

it('reveals only a successful frame, follows playback and redraws a paused seek', () => {
  const s = surface()
  const { video, canvas, gl, page } = s
  video.readyState = 1
  const layer = s.mount()
  expect(canvas.hidden).toBe(true)
  video.readyState = 2
  gl.getError = () => 1
  s.frame!()
  expect(canvas.hidden).toBe(true)
  gl.getError = () => 0
  s.frame!()
  expect([canvas.hidden, canvas.width, canvas.height]).toEqual([false, 640, 360])
  video.dispatchEvent(new Event('timeupdate'))
  expect(gl.drawArrays).toHaveBeenCalledTimes(2)
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  expect(s.frame).toBeUndefined()
  video.paused = true
  video.dispatchEvent(new Event('seeked'))
  expect(gl.drawArrays).toHaveBeenCalledTimes(2)
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  video.videoWidth = 7680
  video.videoHeight = 4320
  video.dispatchEvent(new Event('seeked'))
  expect([canvas.width, canvas.height]).toEqual([4096, 2304])
  const late = s.frame!
  layer.destroy()
  expect(s.frame).toBeUndefined()
  late()
  expect(s.frame).toBeUndefined()
  expect(canvas.hidden).toBe(true)
  expect(gl.drawArrays).toHaveBeenCalledTimes(4)
})

it('falls back to events and releases resources across context loss and teardown', () => {
  const { mount, gl, canvas, video } = surface(false)
  gl.texImage2D = () => { throw new Error('upload refused') }
  const layer = mount()
  expect(canvas.hidden).toBe(true)
  gl.texImage2D = () => {}
  video.dispatchEvent(new Event('loadeddata'))
  video.dispatchEvent(new Event('timeupdate'))
  const lost = new Event('webglcontextlost', { cancelable: true })
  canvas.dispatchEvent(lost)
  expect(lost.defaultPrevented).toBe(true)
  expect(canvas.hidden).toBe(true)
  video.dispatchEvent(new Event('seeked'))
  expect(gl.drawArrays).toHaveBeenCalledTimes(2)
  canvas.dispatchEvent(new Event('webglcontextrestored'))
  expect(canvas.hidden).toBe(false)
  layer.destroy()
  layer.destroy()
  expect(canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))).toBe(true)
  canvas.dispatchEvent(new Event('webglcontextrestored'))
  video.dispatchEvent(new Event('timeupdate'))
  expect(gl.drawArrays).toHaveBeenCalledTimes(3)
  for (const release of [gl.deleteTexture, gl.deleteBuffer, gl.deleteProgram]) expect(release).toHaveBeenCalledTimes(2)
})
