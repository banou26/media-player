import { readFileSync, writeFileSync } from 'node:fs'

const FILES = { restoreS: 'Restore_CNN_S', restoreM: 'Restore_CNN_M', upscaleS: 'Upscale_CNN_x2_S', upscaleM: 'Upscale_CNN_x2_M' }
const WHEN = 'OUTPUT.w MAIN.w / 1.200 > OUTPUT.h MAIN.h / 1.200 > *'
const digits = (n) => String(Number(Number(n).toPrecision(5))).replace(/^(-?)0\./, '$1.')

/** Upstream's hooks use a dozen line shapes. Anything else stops the script, so a new upstream version cannot slip by. */
export const parse = (glsl) => glsl.split(/^(?=\/\/!DESC )/m).slice(1).map((block) => {
  const reads = [], macros = {}, taps = []
  let save, bias, adds = 0, shuffle = false
  const line = (text) => {
    let m
    if ((m = /^\/\/!(\w+) (.+)$/.exec(text))) {
      const [, key, value] = m
      if (key === 'SAVE') save = value
      else if (key === 'WIDTH' || key === 'HEIGHT') {
        if (!(m = /^\w+\.[wh]( 2 \*)?$/.exec(value))) return false
        shuffle ||= !!m[1]
      } else return { DESC: true, BIND: true, HOOK: value === 'MAIN', COMPONENTS: value === '4', WHEN: value === WHEN }[key]
      return true
    }
    // go_n(x, y) is a texel of a 3 by 3 window, g_n the texel itself; half of them keep what is above 0, half what is below
    if ((m = /^#define (go?_\d+)(?:\(x_off, y_off\))? \((?:max\((-?)\()?(\w+)_tex(?:Off\(vec2\(x_off, y_off\)\)|\(\3_pos\))(?:\), 0\.0\))?\)$/.exec(text))) {
      macros[m[1]] = [m[3], m[2] === undefined ? 0 : m[2] ? -1 : 1]
      if (!reads.includes(m[3])) reads.push(m[3])
      return true
    }
    if ((m = /^(?:vec4 result =|result \+=) mat4\(([^()]+)\) \* (go?_\d+)(?:\((\S+), (\S+)\))?;$/.exec(text))) {
      const [texture, sign] = macros[m[2]]
      return taps.push({ texture, sign, x: +(m[3] ?? 0), y: +(m[4] ?? 0), numbers: m[1].split(', ') })
    }
    if ((m = /^result \+= vec4\(([^()]+)\);$/.exec(text))) return bias = m[1].split(', ')
    if (text === 'return result + MAIN_tex(MAIN_pos);') return adds = 1
    return text === 'vec4 hook() {' || text === '}' || text === 'return result;'
  }
  const lines = block.split('\n').map((text) => text.trim()).filter(Boolean)
  for (const text of lines) if (!line(text) && !shuffle) throw new Error('Unknown line: ' + text.slice(0, 120))
  return { save, reads, taps, bias, adds, shuffle }
})

/** One pass as [textures read, window size, adds the picture, numbers]. Texture 0 is the picture, n what pass n made. */
export const tableOf = (passes) => {
  const names = ['MAIN']
  return passes.filter((pass) => !pass.shuffle).map(({ save, reads, taps, bias, adds }) => {
    const size = taps.some(({ x, y }) => x || y) ? 3 : 1
    const around = size === 3 ? [-1, 0, 1] : [0]
    const numbers = reads.flatMap((texture) => around.flatMap((x) => around.flatMap((y) =>
      (texture === 'MAIN' ? [0] : [1, -1]).flatMap((sign) => {
        const found = taps.filter((tap) => tap.texture === texture && tap.sign === sign && tap.x === x && tap.y === y)
        if (found.length !== 1 || found[0].numbers.length !== 16) throw new Error('A tap is missing')
        return found[0].numbers
      }))))
    if (numbers.length !== taps.length * 16 || bias.length !== 4) throw new Error('Numbers left over')
    const from = reads.map((texture) => names.indexOf(texture))
    if (from.includes(-1)) throw new Error('Reads a texture no pass made')
    names.push(save)
    return `[[${from}],${size},${adds},[${[...numbers, ...bias].map(digits)}]]`
  })
}

if (process.argv[1] === import.meta.filename) {
  const [vendor, out, check] = process.argv.slice(2)
  const text = [
    '/*! Anime4K, MIT License, Copyright (c) 2019-2021 bloc97. The full text is in ./LICENSE. */',
    '// Written by scripts/anime4k.mjs from vendor/anime4k. Change it there.',
    'export type Pass = [reads: number[], size: number, adds: number, numbers: number[]]',
    ...Object.entries(FILES).map(([name, file]) =>
      `export const ${name}: Pass[] = [\n${tableOf(parse(readFileSync(`${vendor}/Anime4K_${file}.glsl`, 'utf8'))).join(',\n')},\n]`),
    '',
  ].join('\n')
  if (!check) writeFileSync(out, text)
  else if (readFileSync(out, 'utf8') !== text) { console.error(out + ' is not what the shaders give'); process.exitCode = 1 }
}
