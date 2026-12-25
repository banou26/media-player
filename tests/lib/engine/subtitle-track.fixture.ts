import type { SubtitleFragment } from 'libav-wasm/build/worker'

const FORMAT = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text']

/** The start of an ASS track in English that its file marks as nothing, as libav-wasm hands it over. */
export const trackHeader = (content: string, streamIndex = 0): SubtitleFragment => ({
  type: 'header', streamIndex, content, format: FORMAT, language: 'eng', title: 'English',
  flags: { default: false, forced: false, original: false, commentary: false, description: false, hearingImpaired: false },
})
