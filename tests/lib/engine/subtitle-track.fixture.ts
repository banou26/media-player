import type { SubtitleFragment, TrackFlags } from 'libav-wasm/build/worker'

const FORMAT = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text']

/** The start of an ASS track in English that its file marks as `flags`, as libav-wasm hands it over. */
export const trackHeader = (content: string, streamIndex = 0, flags: Partial<TrackFlags> = {}): SubtitleFragment => ({
  type: 'header', streamIndex, content, format: FORMAT, language: 'eng', title: 'English',
  flags: { default: false, forced: false, original: false, commentary: false, description: false, hearingImpaired: false, ...flags },
})
