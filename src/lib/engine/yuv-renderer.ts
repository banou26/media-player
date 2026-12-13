import type { DecodedVideoFrame as Frame } from 'libav-wasm'

// Apply the same code value offsets and Y'CbCr matrix in both renderers.
// Unknown SD material usually uses 601, HD uses 709.
const conversion = (frame: Frame) => {
  const matrix = frame.colorMatrix
  const sd = ['smpte170m', 'bt470bg', 'bt601'].includes(matrix) || (matrix === 'unknown' && frame.height <= 576)
  const [kr, kb] = matrix === 'bt2020nc' ? [0.2627, 0.0593] : sd ? [0.299, 0.114] : [0.2126, 0.0722]
  const kg = 1 - kr - kb
  const limited = frame.colorRange === 'limited'
  const scale = frame.bitDepth === 10 ? 4 : 1
  const max = 256 * scale - 1
  const y = limited ? max / (219 * scale) : 1
  const c = limited ? max / (224 * scale) : 1
  const red = 2 * (1 - kr) * c
  const blue = 2 * (1 - kb) * c
  return {
    max, black: limited ? 16 * scale / max : 0, neutral: 128 * scale / max,
    y, red, blue, greenU: -kb * blue / kg, greenV: -kr * red / kg,
  }
}

const samples = (plane: Frame['y'], bytes: number) => bytes === 1 ? plane
  : new Uint16Array(plane.buffer, plane.byteOffset, plane.byteLength / 2)

const planes = (frame: Frame) => {
  const bytes = frame.bitDepth === 10 ? 2 : 1
  const x = frame.chromaSubsampling === '444' ? 1 : 2
  const y = frame.chromaSubsampling === '420' ? 2 : 1
  const plane = (data: Frame['y'], stride: number, dx: number, dy: number) => ({
    data: samples(data, bytes), stride: stride / bytes,
    width: Math.ceil(frame.width / dx), height: Math.ceil(frame.height / dy),
  })
  return [
    plane(frame.y, frame.yStride, 1, 1),
    plane(frame.u, frame.uStride, x, y),
    plane(frame.v, frame.vStride, x, y),
  ]
}

const cpuRenderer = (canvas: HTMLCanvasElement) => {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Cannot create a canvas for video playback')
  let image: ImageData
  return (frame: Frame) => {
    const [y, u, v] = planes(frame)
    const m = conversion(frame)
    const { width, height } = canvas
    if (image?.width !== width || image.height !== height) image = ctx.createImageData(width, height)
    let i = 0
    for (let row = 0; row < height; ++row) {
      const cy = frame.chromaSubsampling === '420' ? row >> 1 : row
      for (let col = 0; col < width; ++col) {
        const x = Math.floor((col + 0.5) * frame.width / width)
        const cx = frame.chromaSubsampling === '444' ? x : x >> 1
        const luma = (y.data[row * y.stride + x] / m.max - m.black) * m.y
        const cb = u.data[cy * u.stride + cx] / m.max - m.neutral
        const cr = v.data[cy * v.stride + cx] / m.max - m.neutral
        image.data[i++] = 255 * (luma + m.red * cr)
        image.data[i++] = 255 * (luma + m.greenU * cb + m.greenV * cr)
        image.data[i++] = 255 * (luma + m.blue * cb)
        image.data[i++] = 255
      }
    }
    ctx.putImageData(image, 0, 0)
  }
}

const gpuRenderer = (gl: WebGL2RenderingContext, ten: boolean) => {
  const program = gl.createProgram()!
  const attach = (type: number, source: string) => {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  attach(gl.VERTEX_SHADER, `#version 300 es
    out vec2 uv;
    void main() {
      vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
      uv = vec2(p.x, 1.0 - p.y);
    }`)
  attach(gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float;
    in vec2 uv;
    uniform highp ${ten ? 'usampler2D' : 'sampler2D'} Y, U, V;
    uniform mat3 rgb;
    uniform vec3 offset;
    uniform vec2 subsampling;
    out vec4 color;
    void main() {
      ivec2 p = ivec2(uv * vec2(textureSize(Y, 0)));
      ivec2 c = ivec2(vec2(p) / subsampling);
      vec3 yuv = vec3(texelFetch(Y,p,0).r, texelFetch(U,c,0).r, texelFetch(V,c,0).r)${ten ? ' / 1023.0' : ''};
      color = vec4(rgb * (yuv - offset), 1.0);
    }`)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'Video shader failed')
  gl.useProgram(program)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  const uniform = (name: string) => gl.getUniformLocation(program, name)
  const rgb = uniform('rgb'), offset = uniform('offset'), subsampling = uniform('subsampling')
  const textures = ['Y', 'U', 'V'].map((name, i) => {
    const texture = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + i)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.uniform1i(uniform(name), i)
    return { texture, w: 0, h: 0 }
  })
  return {
    ten,
    draw(frame: Frame) {
      const m = conversion(frame)
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
      gl.uniformMatrix3fv(rgb, false, [m.y, m.y, m.y, 0, m.greenU, m.blue, m.red, m.greenV, 0])
      gl.uniform3f(offset, m.black, m.neutral, m.neutral)
      gl.uniform2f(subsampling, frame.chromaSubsampling === '444' ? 1 : 2, frame.chromaSubsampling === '420' ? 2 : 1)
      planes(frame).forEach(({ width, height, stride, data }, i) => {
        const plane = textures[i]
        gl.activeTexture(gl.TEXTURE0 + i)
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, stride)
        const format = ten ? gl.RED_INTEGER : gl.RED
        const type = ten ? gl.UNSIGNED_SHORT : gl.UNSIGNED_BYTE
        if (plane.w !== width || plane.h !== height) {
          gl.texImage2D(gl.TEXTURE_2D, 0, ten ? gl.R16UI : gl.R8, width, height, 0, format, type, data)
          plane.w = width
          plane.h = height
        } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, format, type, data)
      })
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
    destroy() {
      for (const { texture } of textures) gl.deleteTexture(texture)
      gl.deleteProgram(program)
    },
  }
}

/** Keep the last picture available to PiP and ambient sampling between paints, including while paused. */
export const createYuvRenderer = (canvas: HTMLCanvasElement) => {
  let gl: WebGL2RenderingContext | null = null
  try {
    gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true })
  } catch { /* WebGL disabled by the host. */ }
  const cpu = gl ? undefined : cpuRenderer(canvas)
  let gpu: ReturnType<typeof gpuRenderer> | undefined
  let last: Frame | undefined
  const draw = (frame: Frame) => {
    last = frame
    if (!gl) return cpu!(frame)
    if (gl.isContextLost()) return
    const ten = frame.bitDepth === 10
    if (gpu?.ten !== ten) {
      gpu?.destroy()
      gpu = gpuRenderer(gl, ten)
    }
    gpu.draw(frame)
  }
  const lost = (event: Event) => { event.preventDefault(); gpu = undefined }
  const restored = () => { if (last) draw(last) }
  canvas.addEventListener('webglcontextlost', lost)
  canvas.addEventListener('webglcontextrestored', restored)
  return {
    draw,
    clear() { last = undefined },
    destroy() {
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('webglcontextrestored', restored)
      gpu?.destroy()
      last = undefined
    },
  }
}
