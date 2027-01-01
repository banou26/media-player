import { describe, expect, it } from 'vite-plus/test'

import { parseSubtitleCues, stripAssFormatting } from '../../../src/lib/engine/subtitle-cues'
import {
  DEFAULT_SUBTITLE_SETTINGS,
  MAX_DROPPED_SUBTITLE_FILES,
  MAX_EXTERNAL_SUBTITLE_BYTES,
  clampSubtitleBackgroundOpacity,
  clampSubtitleFontScale,
  clampSubtitleOffset,
  clampSubtitlePosition,
  detectSubtitleFormat,
  isSubtitleFile,
  readDroppedSubtitleFiles,
  subtitleLabelFromFilename,
} from '../../../src/lib/utils/external-subtitles'

describe('subtitle formatting & cue parsing', () => {
  it('strips ASS override tags and vector drawing blocks while preserving line breaks', () => {
    const raw = '{\\an8\\pos(640,120)\\i1}Hello{\\i0}\\N{\\p1}m 0 0 l 100 0 100 100{\\p0}world\\h!'
    expect(stripAssFormatting(raw)).toBe('Hello\nworld !')
  })

  it('parses ASS drawing-only cues out and keeps dialogue text in parseSubtitleCues', () => {
    const ass = [
      '[Script Info]',
      'ScriptType: v4.00+',
      '',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: Default,Liberation Sans,48,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,10,1',
      '',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,{\\p1}m 0 0 l 100 0 100 100{\\p0}',
      'Dialogue: 0,0:00:02.00,0:00:05.00,Default,,0,0,0,,{\\pos(100,200)\\fad(100,100)}Line one\\NLine two',
    ].join('\n')

    expect(parseSubtitleCues(ass, 'ass')).toEqual([
      { start: 2, end: 5, text: 'Line one\nLine two' },
    ])
  })
})

describe('subtitle settings clamps', () => {
  it('clamps offset to [-300, 300] and normalizes -0', () => {
    expect(clampSubtitleOffset(-0)).toBe(0)
    expect(Object.is(clampSubtitleOffset(-0), 0)).toBe(true)
    expect(clampSubtitleOffset(1.234)).toBe(1.23)
    expect(clampSubtitleOffset(500)).toBe(300)
    expect(clampSubtitleOffset(-500)).toBe(-300)
    expect(clampSubtitleOffset(Number.NaN)).toBe(0)
  })

  it('clamps fontScale and backgroundOpacity cleanly', () => {
    expect(DEFAULT_SUBTITLE_SETTINGS).toEqual({
      offset: 0,
      simpleMode: false,
      fontScale: 1,
      backgroundOpacity: 0.75,
      position: null,
      renderHeight: 0,
      fontPreset: 'none',
    })
    expect(clampSubtitleFontScale(0.1)).toBe(0.5)
    expect(clampSubtitleFontScale(3)).toBe(2)
    expect(clampSubtitleFontScale(1.12)).toBe(1.1)
    expect(clampSubtitleBackgroundOpacity(-0.2)).toBe(0)
    expect(clampSubtitleBackgroundOpacity(1.5)).toBe(1)
    expect(clampSubtitleBackgroundOpacity(0.5)).toBe(0.5)
    expect(clampSubtitlePosition({ x: -1, y: 2 })).toEqual({ x: 0, y: 1 })
  })
})

describe('dropped subtitle file helpers', () => {
  it('detects supported subtitle formats and infers filename labels and languages', () => {
    expect(detectSubtitleFormat('Show.S01E01.srt')).toBe('srt')
    expect(detectSubtitleFormat('SHOW.VTT')).toBe('vtt')
    expect(detectSubtitleFormat('fansub.ass')).toBe('ass')
    expect(detectSubtitleFormat('legacy.ssa')).toBe('ass')
    expect(detectSubtitleFormat('episode.mkv')).toBeNull()

    expect(isSubtitleFile({ name: 'episode.mkv', type: 'video/x-matroska' })).toBe(false)
    expect(isSubtitleFile({ name: 'episode.ass', type: '' })).toBe(true)
    expect(isSubtitleFile({ name: 'track', type: 'text/vtt' })).toBe(true)

    expect(subtitleLabelFromFilename('Frieren.S01E01.en.srt')).toEqual({ label: 'Frieren.S01E01.en', language: 'en' })
    expect(subtitleLabelFromFilename('Frieren.zh-Hans.ass')).toEqual({ label: 'Frieren.zh-Hans', language: 'zh-Hans' })
    expect(subtitleLabelFromFilename('movie.pt-BR.vtt')).toEqual({ label: 'movie.pt-BR', language: 'pt-BR' })
    expect(subtitleLabelFromFilename('fansub.jpn.srt')).toEqual({ label: 'fansub.jpn', language: 'ja' })
    expect(subtitleLabelFromFilename('film.fre.srt')).toEqual({ label: 'film.fre', language: 'fr' })
    expect(subtitleLabelFromFilename('film.ger.srt')).toEqual({ label: 'film.ger', language: 'de' })
    expect(subtitleLabelFromFilename('show.chs.ass')).toEqual({ label: 'show.chs', language: 'zh-Hans' })
    expect(subtitleLabelFromFilename('show.cht.ass')).toEqual({ label: 'show.cht', language: 'zh-Hant' })
    expect(subtitleLabelFromFilename('show.sc.ass')).toEqual({ label: 'show.sc', language: 'zh-Hans' })
    expect(subtitleLabelFromFilename('show.tc.ass')).toEqual({ label: 'show.tc', language: 'zh-Hant' })
    expect(subtitleLabelFromFilename('show.zh-cn.ass')).toEqual({ label: 'show.zh-cn', language: 'zh-Hans' })
    expect(subtitleLabelFromFilename('show.zh-sg.ass')).toEqual({ label: 'show.zh-sg', language: 'zh-Hans' })
    expect(subtitleLabelFromFilename('show.zh-tw.ass')).toEqual({ label: 'show.zh-tw', language: 'zh-Hant' })
    expect(subtitleLabelFromFilename('show.zh-hk.ass')).toEqual({ label: 'show.zh-hk', language: 'zh-Hant' })
    expect(subtitleLabelFromFilename('episode.en-US.vtt')).toEqual({ label: 'episode.en-US', language: 'en-US' })
    expect(subtitleLabelFromFilename('hearing.sdh.srt')).toEqual({ label: 'hearing.sdh', language: 'und' })
    expect(subtitleLabelFromFilename('custom-subs.srt')).toEqual({ label: 'custom-subs', language: 'und' })
  })

  it.each([
    ['en', 'Film.en.hi.srt', 'Film.en-HI.srt', 'Film.en.sdh.srt', 'Film.en.cc.forced.srt', 'Film [en] (SDH).srt', 'Film_en.srt', 'en.srt'],
    ['en', '2_English.srt', 'Film.English.hi.srt', 'Film (English) [SDH].srt', 'English.srt'],
    ['fr', '3_French.srt', 'Film.Français.srt'],
    ['hi', 'Film.hi.srt', 'Film.WEB.hi.srt', 'Film.hi.sdh.srt', 'Film.en.hin.srt'],
    ['pt-BR', 'Film.pt-BR.forced.srt', 'Film_pt_BR.srt'],
    ['und', 'Iron Man.srt', 'Johnny English.srt', 'Spider-Man.srt', 'Let It Be.srt', 'Film.sdh.srt', 'Film.cc.srt', 'Film.forced.srt', 'sdh.srt'],
  ])('reads %s from %s', (language, ...names) => {
    expect(names.map((name) => subtitleLabelFromFilename(name))).toEqual(names.map((name) => ({ label: name.slice(0, -4), language })))
  })

  it('reads dropped subtitle files, skips non-subtitles and oversized files, and enforces file count caps', async () => {
    const srt = new File(['1\n00:00:01,000 --> 00:00:03,000\nHello\n'], 'Movie.en.srt', { type: 'application/x-subrip' })
    const ass = new File(['[Events]\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Hi\n'], 'Movie.ja.ass', { type: '' })
    const mkv = new File(['not-a-subtitle'], 'Movie.mkv', { type: 'video/x-matroska' })
    const oversized = {
      name: 'huge.srt',
      type: 'application/x-subrip',
      size: MAX_EXTERNAL_SUBTITLE_BYTES + 1,
      arrayBuffer: () => { throw new Error('oversized file should not be read') },
    } as unknown as File

    const tracks = await readDroppedSubtitleFiles([mkv, oversized, srt, ass], 'test-drop')
    expect(tracks).toHaveLength(2)
    expect(tracks[0]).toMatchObject({
      format: 'srt',
      language: 'en',
      label: 'Movie.en',
      content: '1\n00:00:01,000 --> 00:00:03,000\nHello\n',
    })
    expect(tracks[0]!.id.startsWith('test-drop:')).toBe(true)
    expect(tracks[1]).toMatchObject({
      format: 'ass',
      language: 'ja',
      label: 'Movie.ja',
    })

    const many = Array.from({ length: MAX_DROPPED_SUBTITLE_FILES + 5 }, (_, index) =>
      new File([`${index}\n00:00:01,000 --> 00:00:02,000\nLine ${index}\n`], `sub-${index}.en.srt`, { type: 'application/x-subrip' }),
    )
    const capped = await readDroppedSubtitleFiles(many, 'cap')
    expect(capped).toHaveLength(MAX_DROPPED_SUBTITLE_FILES)
  })

  it.each([
    ['an empty file', 'Film.ass', ''],
    ['an SRT named .ass', 'Film.ass', '1\n00:00:01,000 --> 00:00:03,000\nHello\n'],
    ['an ASS without a line', 'Film.ass', '[Script Info]\nScriptType: v4.00+\n\n[Events]\nFormat: Layer, Start, End, Text\n'],
    ['a web page named .srt', 'Film.srt', '<!doctype html><title>Not found</title>'],
    ['a VTT without a line', 'Film.vtt', 'WEBVTT\n\nNOTE nothing yet\n'],
  ])('leaves out %s', async (_, name, content) => {
    expect(await readDroppedSubtitleFiles([new File([content], name)])).toEqual([])
  })

  it('reads a file from before UTF-8 in the language of its name', async () => {
    const hello = Uint8Array.of(0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2)
    const [track] = await readDroppedSubtitleFiles([new File(['1\n00:00:01,000 --> 00:00:03,000\n', hello], 'Film.ru.srt')])
    expect(track!.content).toContain('Привет')
  })
})
