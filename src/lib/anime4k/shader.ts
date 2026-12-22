import type { Pass } from './networks'

export const vertex = `@vertex fn v(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32(i & 1), f32(i >> 1)) * 4 - 1, 0, 1);
}`

/** One pass as a fragment shader that writes rgba16float. Outside the picture upstream repeats the edge. */
export const shaderOf = ([reads, size, adds, numbers]: Pass) => {
  let at = 0
  const take = (count: number) => numbers.slice(at, at += count).join()
  const around = size === 3 ? [-1, 0, 1] : [0]
  const sums = reads.flatMap((read, t) => around.flatMap((x) => around.map((y) => `
  a = at(t${t}, p + vec2i(${x}, ${y}));
  ${read === 0 ? `r += mat4x4f(${take(16)}) * a;` : `r += mat4x4f(${take(16)}) * max(a, vec4f()) + mat4x4f(${take(16)}) * max(-a, vec4f());`}`)))
  return `${vertex}
${reads.map((_, t) => `@group(0) @binding(${t}) var t${t}: texture_2d<f32>;`).join('\n')}
${adds ? `@group(0) @binding(${reads.length}) var picture: texture_2d<f32>;` : ''}
fn at(t: texture_2d<f32>, p: vec2i) -> vec4f {
  return textureLoad(t, clamp(p, vec2i(), vec2i(textureDimensions(t)) - 1), 0);
}
@fragment fn f(@builtin(position) q: vec4f) -> @location(0) vec4f {
  let p = vec2i(q.xy);
  var a: vec4f;
  var r = vec4f();${sums.join('')}
  return r + vec4f(${take(4)})${adds ? ' + at(picture, p)' : ''};
}`
}
