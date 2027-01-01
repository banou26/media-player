export const DEBAND_VERTEX_SHADER = `attribute vec2 position;
varying vec2 uv;
void main() {
  uv = position * vec2(0.5, -0.5) + 0.5;
  gl_Position = vec4(position, 0.0, 1.0);
}`

export const DEBAND_FRAGMENT_SHADER = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 uv;
uniform sampler2D picture;
uniform vec2 pixel;
uniform int iterations;
uniform float threshold, range, grain;

// Stable across redraws of a paused frame.
float noiseAt(vec2 p) {
  vec2 q = fract(p * vec2(0.75487766, 0.56984029));
  q += dot(q, q.yx + 5.32);
  return fract(q.x * q.y);
}

vec3 at(vec2 offset) {
  return texture2D(picture, clamp(uv + offset * pixel, 0.0, 1.0)).rgb;
}

void main() {
  vec2 p = gl_FragCoord.xy;
  vec3 color = at(vec2(0.0));
  for (int i = 1; i <= 4; ++i) {
    if (i > iterations) break;
    vec2 seed = p + float(i) * vec2(17.0, 43.0);
    float angle = 6.2831853 * noiseAt(seed);
    float radius = range * float(i) * noiseAt(seed.yx + 9.0);
    vec2 d = vec2(cos(angle), sin(angle)) * radius;
    vec2 r = vec2(-d.y, d.x);
    vec3 a = at(d), b = at(-d), c = at(r), e = at(-r);
    // Check each neighbor before averaging so opposite edges cannot cancel.
    vec3 diff = max(max(abs(a - color), abs(b - color)), max(abs(c - color), abs(e - color)));
    if (max(max(diff.r, diff.g), diff.b) < threshold / float(i)) {
      color = mix(color, (a + b + c + e) * 0.25, 0.8);
    }
  }
  float dither = noiseAt(p) - noiseAt(p.yx + 71.0);
  gl_FragColor = vec4(clamp(color + grain * dither, 0.0, 1.0), 1.0);
}`

export const buildDebandShaders = (webgl2: boolean) => {
  const vertex = DEBAND_VERTEX_SHADER, fragment = DEBAND_FRAGMENT_SHADER
  if (!webgl2) return { vertex, fragment }
  const version = '#version 300 es\n'
  return {
    vertex: version + vertex.replace('attribute', 'in').replace('varying', 'out'),
    fragment: version + fragment.replace('varying', 'out vec4 result;\nin')
      .replace('texture2D', 'texture').replace('gl_FragColor', 'result'),
  }
}
