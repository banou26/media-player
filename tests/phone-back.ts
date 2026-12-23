declare global {
  interface Window { phoneBack: () => boolean }
}

/**
 * Gives a page Chrome's Back on Android, by its button or by a swipe from the side: it closes the newest close watcher, on the
 * first page of a visit too, and only when there is none does it leave the page, which is up to the caller then. A page of
 * another process takes it by its source, so it holds all that it needs.
 */
export const installPhoneBack = () => {
  const watchers: EventTarget[] = []
  class CloseWatcher extends EventTarget {
    constructor() {
      super()
      watchers.push(this)
    }

    destroy() {
      if (watchers.includes(this)) watchers.splice(watchers.indexOf(this), 1)
    }
  }
  Object.assign(window, { CloseWatcher, phoneBack: () => !!watchers.pop()?.dispatchEvent(new Event('close')) })
}
