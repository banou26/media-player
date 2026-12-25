import { vi } from 'vite-plus/test'

/** From here on time goes by only as `pass` says. */
export const stopTime = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

/** Lets time go by at once, and what that did be drawn, its fades to their end. */
export const pass = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms)
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  await Promise.allSettled(document.getAnimations().flatMap((fade) => fade instanceof CSSTransition ? fade.finished : []))
}
