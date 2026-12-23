/** What taps have allowed to play, one element of each kind for as long as the page lives. */
const allowed: Partial<Pick<HTMLElementTagNameMap, 'audio' | 'video'>> = {}

/**
 * Lets what a tap opens start by itself, with sound, however long it takes to come. Safari starts an element by itself
 * only once a tap has loaded or played that very element, and the file from a picker comes long after the tap.
 *
 * Call it in the tap, before anything is awaited. It makes one element of the kind and keeps it. Each player that is
 * given a file to read takes the video while no other has it, so the films after it start by themselves as well, and
 * Apple's full screen player stays open from one player to the next. The element is returned for a host that plays on it
 * itself.
 */
export const allowAutoplay = <Kind extends 'audio' | 'video' = 'video'>(kind = 'video' as Kind): HTMLElementTagNameMap[Kind] => {
  const element = allowed[kind] ??= document.createElement(kind)
  // or it opens an iPhone's own player whenever it starts
  element.setAttribute('playsinline', '')
  // what has a source had its tap before, and would start over
  if (element.networkState === element.NETWORK_EMPTY) element.load()
  return element
}

/** The allowed video, unless a player has it. */
export const freeVideo = () => allowed.video?.parentNode ? undefined : allowed.video

/** For an element that is of no use to the next player, which then has one of its own. */
export const forget = (element: HTMLMediaElement) => {
  const kind = element.localName as 'audio' | 'video'
  if (allowed[kind] === element) delete allowed[kind]
}
