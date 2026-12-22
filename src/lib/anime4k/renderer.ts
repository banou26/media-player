import type { Pass } from './networks'
import { shaderOf, vertex } from './shader'

// GPUTextureUsage, whose values TypeScript's DOM types leave out
const COPY_DST = 2, TEXTURE_BINDING = 4, RENDER_ATTACHMENT = 16

const LUMA = 'vec3f(.299, .587, .114)'

/** Clamp_Highlights: the brightest luma within two pixels, across and then down. */
const peakShader = (across: boolean) => `${vertex}
@group(0) @binding(0) var t: texture_2d<f32>;
@fragment fn f(@builtin(position) q: vec4f) -> @location(0) vec4f {
  let p = vec2i(q.xy);
  let last = vec2i(textureDimensions(t)) - 1;
  var peak = 0.0;
  for (var i = -2; i <= 2; i++) {
    let c = textureLoad(t, clamp(p + ${across ? 'vec2i(i, 0)' : 'vec2i(0, i)'}, vec2i(), last), 0);
    peak = max(peak, ${across ? `dot(c.rgb, ${LUMA})` : 'c.r'});
  }
  return vec4f(peak, 0, 0, 1);
}`

/** Depth to space, the smooth enlargement under it, and the highlights held to that peak, straight onto the canvas. */
const finishShader = `${vertex}
@group(0) @binding(0) var picture: texture_2d<f32>;
@group(0) @binding(1) var detail: texture_2d<f32>;
@group(0) @binding(2) var peak: texture_2d<f32>;
@group(0) @binding(3) var smooth_: sampler;
@fragment fn f(@builtin(position) q: vec4f) -> @location(0) vec4f {
  let p = vec2u(q.xy);
  let uv = q.xy / vec2f(textureDimensions(picture) * 2);
  let color = textureSampleLevel(picture, smooth_, uv, 0).rgb + textureLoad(detail, p / 2, 0)[(p.y & 1) * 2 + (p.x & 1)];
  let luma = dot(color, ${LUMA});
  return vec4f(color - max(0, luma - textureSampleLevel(peak, smooth_, uv, 0).r), 1);
}`

/** Restores and doubles a picture of one size. `picture` is filled by the caller before each `draw`. */
export const createRenderer = async (device: GPUDevice, width: number, height: number, restore: Pass[], upscale: Pass[], format: GPUTextureFormat) => {
  const textures: GPUTexture[] = []
  const make = (kind: GPUTextureFormat, usage = 0) => {
    const texture = device.createTexture({ size: [width, height], format: kind, usage: usage | RENDER_ATTACHMENT | TEXTURE_BINDING })
    textures.push(texture)
    return texture
  }
  const picture = make('rgba16float', COPY_DST)
  const restored = make('rgba16float'), across = make('r16float'), peak = make('r16float')
  // both networks write their passes to the same textures, one after the other
  const shared = Array.from({ length: Math.max(restore.length - 1, upscale.length) }, () => make('rgba16float'))
  const smooth = device.createSampler({ magFilter: 'linear', minFilter: 'linear' })

  const step = async (code: string, reads: GPUTexture[], to: GPUTexture | undefined, sampler?: GPUSampler) => {
    const module = device.createShaderModule({ code })
    const pipeline = await device.createRenderPipelineAsync({
      layout: 'auto', vertex: { module, entryPoint: 'v' },
      fragment: { module, entryPoint: 'f', targets: [{ format: to?.format ?? format }] },
    })
    const resources: GPUBindingResource[] = [...reads.map((texture) => texture.createView()), ...sampler ? [sampler] : []]
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: resources.map((resource, binding) => ({ binding, resource })) })
    return { pipeline, group, view: to?.createView() }
  }
  const network = (passes: Pass[], from: GPUTexture, last?: GPUTexture) => {
    const made = [from, ...shared]
    return passes.map((pass, i) => step(shaderOf(pass), [...pass[0].map((read) => made[read]!), ...pass[2] ? [from] : []],
      last && i === passes.length - 1 ? last : shared[i]!))
  }
  const steps = await Promise.all([
    step(peakShader(true), [picture], across), step(peakShader(false), [across], peak),
    ...network(restore, picture, restored), ...network(upscale, restored),
    step(finishShader, [restored, shared[upscale.length - 1]!, peak], undefined, smooth),
  ])
  return {
    picture,
    draw: (encoder: GPUCommandEncoder, canvas: GPUTextureView, timestamps?: GPUQuerySet) => {
      steps.forEach(({ pipeline, group, view }, i) => {
        const pass = encoder.beginRenderPass({
          colorAttachments: [{ view: view ?? canvas, loadOp: 'clear', storeOp: 'store' }],
          ...timestamps && i === 0 ? { timestampWrites: { querySet: timestamps, beginningOfPassWriteIndex: 0 } } : {},
          ...timestamps && i === steps.length - 1 ? { timestampWrites: { querySet: timestamps, endOfPassWriteIndex: 1 } } : {},
        })
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.draw(3)
        pass.end()
      })
    },
    destroy: () => { for (const texture of textures) texture.destroy() },
  }
}
