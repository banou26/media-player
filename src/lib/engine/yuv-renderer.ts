import type { DecodedVideoFrame as Frame } from 'libav-wasm'

// Apply the same code value offsets and Y'CbCr matrix in both renderers.
// Unknown SD material usually uses 601, HD uses 709.
// transferMode: 0 SDR passthrough, 1 PQ, 2 HLG, 3 SDR BT.2020 gamut map.
const conversion = (frame: Frame) => {
  const matrix = frame.colorMatrix
  const sd = ['smpte170m', 'bt470bg', 'bt601'].includes(matrix) || (matrix === 'unknown' && frame.width < 1280 && frame.height <= 576)
  const [kr, kb] = matrix === 'bt2020nc' ? [0.2627, 0.0593] : sd ? [0.299, 0.114] : [0.2126, 0.0722]
  const kg = 1 - kr - kb
  const limited = frame.colorRange === 'limited'
  const scale = frame.bitDepth === 10 ? 4 : 1
  const max = 256 * scale - 1
  const y = limited ? max / (219 * scale) : 1
  const c = limited ? max / (224 * scale) : 1
  const red = 2 * (1 - kr) * c
  const blue = 2 * (1 - kb) * c
  const transferMode = frame.colorTransfer === 'smpte2084' ? 1
    : frame.colorTransfer === 'arib-std-b67' ? 2
      : frame.colorPrimaries === 'bt2020' ? 3 : 0
  const gamut2020 = frame.colorPrimaries === 'bt2020'
    || ((transferMode === 1 || transferMode === 2) && frame.colorPrimaries === 'unknown' && matrix === 'bt2020nc')
  return {
    max, black: limited ? 16 * scale / max : 0, neutral: 128 * scale / max,
    y, red, blue, greenU: -kb * blue / kg, greenV: -kr * red / kg,
    transferMode, gamut2020,
  }
}

const PQ_M1 = 0.1593017578125
const PQ_M2 = 78.84375
const PQ_C1 = 0.8359375
const PQ_C2 = 18.8515625
const PQ_C3 = 18.6875
const HLG_A = 0.17883277
const HLG_B = 0.28466892
const HLG_C = 0.55991073
const BT2390_E_MAX = 0.751827096247041
const BT2390_MAX_LUM = 0.7723702483460422
const BT2390_KS = 0.6585553725190634

const clamp01 = (v: number) => v < 0 ? 0 : v > 1 ? 1 : v
const safePow = (x: number, y: number) => x <= 0 ? 0 : Math.pow(x, y)
const pqToNits = (v: number) => {
  const p = safePow(clamp01(v), 1 / PQ_M2)
  const num = Math.max(p - PQ_C1, 0)
  const den = Math.max(PQ_C2 - PQ_C3 * p, 1e-12)
  return 10000 * safePow(num / den, 1 / PQ_M1)
}
const nitsToPq = (n: number) => {
  const ym = safePow(clamp01(n / 10000), PQ_M1)
  return safePow((PQ_C1 + PQ_C2 * ym) / (1 + PQ_C3 * ym), PQ_M2)
}
const hlgInvOetf = (v: number) => {
  const x = clamp01(v)
  return x <= 0.5 ? (x * x) / 3 : (Math.exp((x - HLG_C) / HLG_A) + HLG_B) / 12
}
const srgbOetf = (v: number) => {
  const x = clamp01(v)
  return x <= 0.0031308 ? 12.92 * x : 1.055 * safePow(x, 1 / 2.4) - 0.055
}
const srgbInvEotf = (v: number) => {
  const x = clamp01(v)
  return x <= 0.04045 ? x / 12.92 : safePow((x + 0.055) / 1.055, 2.4)
}
const toBt709Linear = (r: number, g: number, b: number): [number, number, number] => [
  1.6604910 * r - 0.5876411 * g - 0.0728499 * b,
  -0.1245505 * r + 1.1328999 * g - 0.0083494 * b,
  -0.0181508 * r - 0.1005789 * g + 1.1187297 * b,
]
const bt2390Scale = (peak: number) => {
  if (peak <= 0) return 0
  const e = Math.min(nitsToPq(peak) / BT2390_E_MAX, 1)
  if (e <= BT2390_KS) return 1 / 203
  const t = (e - BT2390_KS) / (1 - BT2390_KS)
  const t2 = t * t
  const t3 = t2 * t
  const p = (2 * t3 - 3 * t2 + 1) * BT2390_KS
    + (t3 - 2 * t2 + t) * (1 - BT2390_KS)
    + (-2 * t3 + 3 * t2) * BT2390_MAX_LUM
  return pqToNits(p * BT2390_E_MAX) / (peak * 203)
}

export const mapToSdr = (r: number, g: number, b: number, transferMode: number, gamut2020: boolean): [number, number, number] => {
  let lr: number, lg: number, lb: number
  if (transferMode === 3) {
    lr = srgbInvEotf(r)
    lg = srgbInvEotf(g)
    lb = srgbInvEotf(b)
  } else {
    if (transferMode === 1) {
      lr = pqToNits(r)
      lg = pqToNits(g)
      lb = pqToNits(b)
    } else {
      const sr = hlgInvOetf(r), sg = hlgInvOetf(g), sb = hlgInvOetf(b)
      const ys = gamut2020
        ? 0.2627 * sr + 0.6780 * sg + 0.0593 * sb
        : 0.2126 * sr + 0.7152 * sg + 0.0722 * sb
      const gain = ys > 0 ? 1000 * Math.pow(ys, 0.2) : 0
      lr = sr * gain
      lg = sg * gain
      lb = sb * gain
    }
    const scale = bt2390Scale(Math.max(lr, lg, lb))
    lr *= scale
    lg *= scale
    lb *= scale
  }
  if (gamut2020) [lr, lg, lb] = toBt709Linear(lr, lg, lb)
  return [srgbOetf(lr), srgbOetf(lg), srgbOetf(lb)]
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

/** The code value of a row between two of its columns, `part` of the way from `left` to `right`. */
const between = (data: Uint8Array | Uint16Array, row: number, left: number, right: number, part: number) =>
  part ? data[row + left] * (1 - part) + data[row + right] * part : data[row + left]

const cpuRenderer = (canvas: HTMLCanvasElement) => {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Cannot create a canvas for video playback')
  let image: ImageData
  return (frame: Frame) => {
    const [y, u, v] = planes(frame)
    const m = conversion(frame)
    const { width, height } = canvas
    const half = frame.chromaSubsampling === '444' ? 0 : 1
    if (image?.width !== width || image.height !== height) image = ctx.createImageData(width, height)
    let i = 0
    for (let row = 0; row < height; ++row) {
      const cy = frame.chromaSubsampling === '420' ? row >> 1 : row
      for (let col = 0; col < width; ++col) {
        // a canvas for pixels that are not square is narrower or wider than the film, and has to show all of its columns
        const x = Math.max(0, (col + 0.5) * frame.width / width - 0.5)
        const left = Math.floor(x), right = Math.min(left + 1, frame.width - 1), part = x - left
        const luma = (between(y.data, row * y.stride, left, right, part) / m.max - m.black) * m.y
        const cb = between(u.data, cy * u.stride, left >> half, right >> half, part) / m.max - m.neutral
        const cr = between(v.data, cy * v.stride, left >> half, right >> half, part) / m.max - m.neutral
        let r = luma + m.red * cr
        let g = luma + m.greenU * cb + m.greenV * cr
        let b = luma + m.blue * cb
        if (m.transferMode !== 0) [r, g, b] = mapToSdr(r, g, b, m.transferMode, m.gamut2020)
        image.data[i++] = 255 * r
        image.data[i++] = 255 * g
        image.data[i++] = 255 * b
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
    uniform int transferMode;
    uniform int gamut2020;
    out vec4 color;
    const float PQ_M1 = 0.1593017578125;
    const float PQ_M2 = 78.84375;
    const float PQ_C1 = 0.8359375;
    const float PQ_C2 = 18.8515625;
    const float PQ_C3 = 18.6875;
    const float HLG_A = 0.17883277;
    const float HLG_B = 0.28466892;
    const float HLG_C = 0.55991073;
    const float BT2390_E_MAX = 0.751827096247041;
    const float BT2390_MAX_LUM = 0.7723702483460422;
    const float BT2390_KS = 0.6585553725190634;
    const mat3 BT2020_TO_709 = mat3(
      1.6604910, -0.1245505, -0.0181508,
      -0.5876411, 1.1328999, -0.1005789,
      -0.0728499, -0.0083494, 1.1187297
    );
    float safePow(float x, float y) { return x <= 0.0 ? 0.0 : pow(x, y); }
    float pqToNits(float v) {
      float p = safePow(clamp(v, 0.0, 1.0), 1.0 / PQ_M2);
      float num = max(p - PQ_C1, 0.0);
      float den = max(PQ_C2 - PQ_C3 * p, 1e-12);
      return 10000.0 * safePow(num / den, 1.0 / PQ_M1);
    }
    float nitsToPq(float n) {
      float ym = safePow(clamp(n / 10000.0, 0.0, 1.0), PQ_M1);
      return safePow((PQ_C1 + PQ_C2 * ym) / (1.0 + PQ_C3 * ym), PQ_M2);
    }
    float hlgInvOetf(float v) {
      float x = clamp(v, 0.0, 1.0);
      return x <= 0.5 ? (x * x) / 3.0 : (exp((x - HLG_C) / HLG_A) + HLG_B) / 12.0;
    }
    float srgbOetf(float v) {
      float x = clamp(v, 0.0, 1.0);
      return x <= 0.0031308 ? 12.92 * x : 1.055 * safePow(x, 1.0 / 2.4) - 0.055;
    }
    float srgbInvEotf(float v) {
      float x = clamp(v, 0.0, 1.0);
      return x <= 0.04045 ? x / 12.92 : safePow((x + 0.055) / 1.055, 2.4);
    }
    float bt2390Scale(float peak) {
      if (peak <= 0.0) return 0.0;
      float e = min(nitsToPq(peak) / BT2390_E_MAX, 1.0);
      if (e <= BT2390_KS) return 1.0 / 203.0;
      float t = (e - BT2390_KS) / (1.0 - BT2390_KS);
      float t2 = t * t;
      float t3 = t2 * t;
      float p = (2.0 * t3 - 3.0 * t2 + 1.0) * BT2390_KS
        + (t3 - 2.0 * t2 + t) * (1.0 - BT2390_KS)
        + (-2.0 * t3 + 3.0 * t2) * BT2390_MAX_LUM;
      return pqToNits(p * BT2390_E_MAX) / (peak * 203.0);
    }
    vec3 codeAt(ivec2 p) {
      ivec2 c = ivec2(vec2(p) / subsampling);
      return vec3(texelFetch(Y,p,0).r, texelFetch(U,c,0).r, texelFetch(V,c,0).r)${ten ? ' / 1023.0' : ''};
    }
    void main() {
      ivec2 size = textureSize(Y, 0);
      // As in cpuRenderer. In steps of 1/256, or the error of a float would mix columns where pixels are square.
      float x = max(round((uv.x * float(size.x) - 0.5) * 256.0) / 256.0, 0.0);
      ivec2 p = ivec2(x, uv.y * float(size.y));
      vec3 yuv = codeAt(p);
      if (fract(x) > 0.0) yuv = mix(yuv, codeAt(ivec2(min(p.x + 1, size.x - 1), p.y)), fract(x));
      vec3 outRgb = rgb * (yuv - offset);
      if (transferMode != 0) {
        vec3 lin;
        if (transferMode == 3) {
          lin = vec3(srgbInvEotf(outRgb.r), srgbInvEotf(outRgb.g), srgbInvEotf(outRgb.b));
        } else {
          if (transferMode == 1) {
            lin = vec3(pqToNits(outRgb.r), pqToNits(outRgb.g), pqToNits(outRgb.b));
          } else {
            vec3 scene = vec3(hlgInvOetf(outRgb.r), hlgInvOetf(outRgb.g), hlgInvOetf(outRgb.b));
            float ys = gamut2020 != 0
              ? dot(scene, vec3(0.2627, 0.6780, 0.0593))
              : dot(scene, vec3(0.2126, 0.7152, 0.0722));
            lin = scene * (ys > 0.0 ? 1000.0 * safePow(ys, 0.2) : 0.0);
          }
          lin *= bt2390Scale(max(lin.r, max(lin.g, lin.b)));
        }
        if (gamut2020 != 0) lin = BT2020_TO_709 * lin;
        outRgb = vec3(srgbOetf(lin.r), srgbOetf(lin.g), srgbOetf(lin.b));
      }
      color = vec4(outRgb, 1.0);
    }`)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'Video shader failed')
  gl.useProgram(program)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  const uniform = (name: string) => gl.getUniformLocation(program, name)
  const rgb = uniform('rgb'), offset = uniform('offset'), subsampling = uniform('subsampling')
  const transferMode = uniform('transferMode'), gamut2020 = uniform('gamut2020')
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
      gl.uniform1i(transferMode, m.transferMode)
      gl.uniform1i(gamut2020, m.gamut2020 ? 1 : 0)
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
