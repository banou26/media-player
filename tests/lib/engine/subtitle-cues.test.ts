import { describe, expect, it } from 'vite-plus/test'

import { parse } from 'ass-compiler'

import { activeSubtitleCues, parseSubtitleCues } from '../../../src/lib/engine/subtitle-cues'
import { parseAssScript } from '../../../src/lib/engine/subtitle-format'

describe('parseSubtitleCues', () => {
  it('parses SRT cues, strips HTML/ASS tags, decodes entities, and sorts by start', () => {
    const srt = [
      '\uFEFF2',
      '00:00:05,500 --> 00:00:08,250',
      '<i>Second &amp; line</i><br/>Line two',
      '',
      '1',
      '00:00:01,000 --> 00:00:03,000',
      '{\\an8}<font color="#ff0000">First &lt;cue&gt;</font>',
      '',
    ].join('\r\n')

    const cues = parseSubtitleCues(srt, 'srt')
    expect(cues).toEqual([
      { start: 1, end: 3, text: 'First <cue>' },
      { start: 5.5, end: 8.25, text: 'Second & line\nLine two', markup: '<i>Second &amp; line</i>\nLine two' },
    ])
  })

  it('parses WebVTT cues while skipping header, NOTE, STYLE, REGION blocks, and cue settings', () => {
    const vtt = [
      'WEBVTT - Demo',
      '',
      'NOTE ignored comment',
      '',
      'STYLE',
      '::cue { color: white; }',
      '',
      '00:01.200 --> 00:04.500 align:center position:50%',
      '<c.yellow>Hello VTT</c>',
      '',
      '01:02:03.000 --> 01:02:05.500',
      'Long hour &quot;cue&quot;',
    ].join('\n')

    expect(parseSubtitleCues(vtt, 'vtt')).toEqual([
      { start: 1.2, end: 4.5, text: 'Hello VTT' },
      { start: 3723, end: 3725.5, text: 'Long hour "cue"' },
    ])
  })

  it('parses ASS/SSA cues via ass-compiler, skipping drawing commands and override tags', () => {
    const ass = [
      '[Script Info]',
      'ScriptType: v4.00+',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,2,2,10,10,10,1',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:01.50,0:00:03.25,Default,,0,0,0,,{\\i1}First\\NSecond\\hword{\\p1}m 0 0 l 10 10{\\p0}',
      'Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,{\\p1}m 0 0 l 5 5{\\p0}',
    ].join('\n')

    expect(parseSubtitleCues(ass, 'ass')).toEqual([
      { start: 1.5, end: 3.25, text: 'First\nSecond word', markup: '<i>First\nSecond word</i>' },
    ])
  })

  it('falls back to Dialogue line parsing on headerless ASS snippets', () => {
    const bare = [
      '[Events]',
      'Dialogue: 0,0:00:02.00,0:00:05.00,Default,,0,0,0,,{\\b1}Bare line',
    ].join('\n')

    expect(parseSubtitleCues(bare, 'ass')).toEqual([
      { start: 2, end: 5, text: 'Bare line', markup: '<b>Bare line</b>' },
    ])
  })

  it('keeps the italics, bold and underline of a line and of its style, and nothing else of its look', () => {
    const lines = [
      ['Default', '{\\an8\\bord2\\blur1}plain, {\\i1}x < y{\\i0} & {\\b700}bold {\\u1}both{\\b400\\u0} again'],
      ['Thoughts', 'mine, {\\i0}not{\\i} mine {\\b1\\rThoughts}once more'],
      ['Default', '{\\fs40\\c&HFF&}large and red'],
    ]
    const ass = [
      '[Script Info]',
      'ScriptType: v4.00+',
      '[V4+ Styles]',
      'Format: Name, Bold, Italic, Underline',
      'Style: Default,0,0,0',
      'Style: Thoughts,0,-1,0',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      ...lines.map(([style, text], index) => `Dialogue: 0,0:00:0${index}.00,0:00:0${index + 1}.00,${style},,0,0,0,,${text}`),
    ].join('\n')
    expect(parseSubtitleCues(ass, 'ass').map(({ text, markup }) => [text, markup])).toEqual([
      ['plain, x < y & bold both again', 'plain, <i>x &lt; y</i> &amp; <b>bold </b><u><b>both</b></u> again'],
      ['mine, not mine once more', '<i>mine, </i>not<i> mine </i><i>once more</i>'],
      ['large and red', undefined],
    ])
  })
})

describe('activeSubtitleCues', () => {
  const cues = [
    { start: 1, end: 3, text: 'A' },
    { start: 2, end: 5, text: 'B' },
    { start: 5, end: 7, text: 'C' },
  ]

  it('matches half-open [start, end) intervals', () => {
    expect(activeSubtitleCues(cues, 0.9)).toEqual([])
    expect(activeSubtitleCues(cues, 1).map((c) => c.text)).toEqual(['A'])
    expect(activeSubtitleCues(cues, 2.5).map((c) => c.text)).toEqual(['A', 'B'])
    expect(activeSubtitleCues(cues, 5).map((c) => c.text)).toEqual(['C'])
    expect(activeSubtitleCues(cues, 7)).toEqual([])
  })
})

describe('parseAssScript parity with ass-compiler', () => {
  it('matches ass-compiler on v4+, v4, custom column order, commas in text, duplicate styles, empty margins, and Banner effects', () => {
    const scripts = [
      [
        '[Script Info]',
        'ScriptType: v4.00+',
        '[V4+ Styles]',
        'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
        'Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,2,2,10,10,10,1',
        'Style: Default,Arial,24,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,1,0,0,100,100,0,0,1,2,2,2,10,10,10,1',
        '[Events]',
        'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
        'Dialogue: 2,0:00:01.25,0:00:03.50,Default,Actor,,, ,Banner;5;0;50,Hello, world, again!',
      ].join('\r\n'),
      [
        '[Script Info]',
        'ScriptType: v4.00',
        '[V4 Styles]',
        'Format: Name, Bold, Italic, Underline',
        'Style: OldStyle,0,-1,1',
        '[Events]',
        'Format: Text, End, Start, Style, Layer, MarginL, MarginR, MarginV, Name, Effect',
        'Dialogue: One, two,0:00:05.00,0:00:02.00,OldStyle,1,4,5,6,Speaker,',
      ].join('\n'),
    ]

    for (const script of scripts) {
      const ours = parseAssScript(script)
      const theirs = parse(script)
      expect(ours.styles.style.map(({ Name, Bold, Italic, Underline }) => ({ Name, Bold, Italic, Underline })))
        .toEqual(theirs.styles.style.map(({ Name, Bold, Italic, Underline }) => ({ Name, Bold, Italic, Underline })))
      expect(ours.events.dialogue.map(({ Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Text }) => ({
        Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, raw: Text.raw,
      }))).toEqual(theirs.events.dialogue.map(({ Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Text }) => ({
        Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, raw: Text.raw,
      })))
    }
    expect(parseAssScript(scripts[0]!).events.dialogue[0]!.Effect).toBe('Banner;5;0;50')
    expect(parseAssScript(scripts[1]!).events.dialogue[0]!.Text.raw).toBe('One')
    expect(parseAssScript(scripts[1]!).events.dialogue[0]!.Effect).toBe('Speaker,')
  })
})
