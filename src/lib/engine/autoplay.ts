/** What taps have allowed to play, one element of each kind for as long as the page lives. */
const allowed: Partial<Pick<HTMLElementTagNameMap, 'audio' | 'video'>> = {}

/** The videos of the players in the page, by the element that each stands behind. */
const inPlayers = new Map<Element, HTMLVideoElement>()

/** What no other player can take. */
const spent = new WeakSet<HTMLMediaElement>()

/**
 * Lets what a tap opens start by itself, with sound, however long it takes to come. Safari starts an element by itself
 * only once a tap has loaded or played that very element, and the file from a picker comes long after the tap.
 *
 * Call it in the tap, before anything is awaited. It allows the players in the page that wait for a file, and keeps one
 * element of the kind for those to come. Each takes the video while no other has it, so the films after it start by
 * themselves as well, and Apple's full screen player stays open from one player to the next. The element is returned for
 * a host that plays on it itself.
 */
export const allowAutoplay = <Kind extends 'audio' | 'video' = 'video'>(kind = 'video' as Kind): HTMLElementTagNameMap[Kind] => {
  const videos = (kind === 'video' ? [...inPlayers.values()] : []) as HTMLElementTagNameMap[Kind][]
  // what has a source had its tap before, and would start over
  const waiting = videos.filter(({ networkState }) => networkState === HTMLMediaElement.NETWORK_EMPTY)
  const element = allowed[kind] ??= waiting.find((one) => !spent.has(one)) ?? document.createElement(kind)
  // or it opens an iPhone's own player whenever it starts
  element.setAttribute('playsinline', '')
  for (const one of new Set([element, ...waiting])) {
    if (one.networkState !== one.NETWORK_EMPTY) continue
    // `load` puts the speed back to the default
    const { playbackRate } = one
    one.load()
    one.playbackRate = playbackRate
  }
  return element
}

/** Puts a player's video behind `place`: the allowed one, as new, while no other has it, or else its `own`. */
export const takeVideo = (place: Element, own: () => HTMLVideoElement) => {
  // in the commit that replaces a player React has the old one out of the page by now, and what it only hides stays there
  const free = allowed.video && !allowed.video.isConnected
  const video = free ? allowed.video! : own()
  if (free) {
    // the browser's own menu sets these
    video.loop = video.controls = false
    video.playbackRate = video.defaultPlaybackRate
  }
  inPlayers.set(place, video)
  place.after(video)
  return video
}

/**
 * For a player that is gone, or shows the video of the page now. Its video stays where the next one, or the page, has put
 * it already: `parent` is what this player had it in.
 */
export const leaveVideo = (place: Element, parent: Node | null) => {
  const video = inPlayers.get(place)!
  inPlayers.delete(place)
  if (video.parentNode === parent && ![...inPlayers.values()].includes(video)) video.remove()
}

/** For an element that is of no use to the next player, which then has one of its own. */
export const forget = (element: HTMLMediaElement) => {
  spent.add(element)
  const kind = element.localName as 'audio' | 'video'
  if (allowed[kind] === element) delete allowed[kind]
}
