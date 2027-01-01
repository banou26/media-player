import { describe, expect, it } from 'vite-plus/test'

import { applyDialogueFontOverride } from '../../../src/lib/engine/subtitle-format'
import { clampSubtitleRenderHeight, normalizeSubtitleFontPreset } from '../../../src/lib/utils/external-subtitles'

const SAMPLE_ASS = [
  '[Script Info]',
  'Title: Test',
  'ScriptType: v4.00+',
  '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1',
  'Style: Main_Alt,Times New Roman,44,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1',
  'Style: Default - Sign,Verdana,52,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,5,10,10,10,1',
  'Style: Main_Title,Georgia,56,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,5,10,10,10,1',
  'Style: Sign_Title,Comic Sans MS,64,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,5,10,10,10,1',
  'Style: OP_Romaji,Impact,40,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,8,10,10,10,1',
  '',
  '[Events]',
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  'Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Hello world',
].join('\n')

describe('applyDialogueFontOverride', () => {
  it('returns the script unchanged for preset none', () => {
    expect(applyDialogueFontOverride(SAMPLE_ASS, 'none')).toBe(SAMPLE_ASS)
  })

  it('rewrites dialogue styles while preserving sign and OP styles and other sections', () => {
    const out = applyDialogueFontOverride(SAMPLE_ASS, 'gandhi')
    expect(out).toContain('Style: Default,Gandhi Sans,48,')
    expect(out).toContain('Style: Main_Alt,Gandhi Sans,44,')
    expect(out).toContain('Style: Default - Sign,Verdana,52,')
    expect(out).toContain('Style: Main_Title,Georgia,56,')
    expect(out).toContain('Style: Sign_Title,Comic Sans MS,64,')
    expect(out).toContain('Style: OP_Romaji,Impact,40,')
    expect(out).toContain('Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Hello world')
  })

  it('supports noto and roboto presets and preserves CRLF line endings', () => {
    const crlf = SAMPLE_ASS.replace(/\n/g, '\r\n')
    const noto = applyDialogueFontOverride(crlf, 'noto')
    expect(noto).toContain('Style: Default,Noto Sans,48,')
    expect(noto).toContain('\r\n')
    const roboto = applyDialogueFontOverride(SAMPLE_ASS, 'roboto')
    expect(roboto).toContain('Style: Default,Roboto,48,')
  })
})

describe('subtitle option normalizers', () => {
  it('clamps render heights to supported presets', () => {
    expect(clampSubtitleRenderHeight(0)).toBe(0)
    expect(clampSubtitleRenderHeight(-100)).toBe(0)
    expect(clampSubtitleRenderHeight(Number.NaN)).toBe(0)
    expect(clampSubtitleRenderHeight(360)).toBe(480)
    expect(clampSubtitleRenderHeight(720)).toBe(720)
    expect(clampSubtitleRenderHeight(2160)).toBe(1080)
  })

  it('normalizes font presets safely', () => {
    expect(normalizeSubtitleFontPreset('gandhi')).toBe('gandhi')
    expect(normalizeSubtitleFontPreset('noto')).toBe('noto')
    expect(normalizeSubtitleFontPreset('roboto')).toBe('roboto')
    expect(normalizeSubtitleFontPreset('invalid')).toBe('none')
    expect(normalizeSubtitleFontPreset(undefined)).toBe('none')
  })
})
