export const isAppleWebKit = () => globalThis.navigator?.vendor === 'Apple Computer, Inc.'
/** An iPhone or iPad. A Mac has the same vendor and no touch points. */
export const isAppleTouch = () => isAppleWebKit() && navigator.maxTouchPoints > 0
