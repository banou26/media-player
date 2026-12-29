{
  let missing = false
  const check = ({ target }) => {
    if (target === document.querySelector('script[type="module"][src]')) missing = true
  }
  addEventListener('error', check, true)
  addEventListener('load', () => {
    removeEventListener('error', check, true)
    if (!missing) {
      // A 200 HTML fallback can give the link an empty sheet without firing an error.
      const link = document.querySelector('link[rel="stylesheet"]')
      if (link && !link.sheet?.cssRules.length) setTimeout(() => { link.href += '?retry' }, 1_000)
      return
    }

    const { body } = document
    body.style.cssText = 'color-scheme:dark;background:#101010;color:white;display:grid;justify-items:center;gap:1rem;margin:30vh auto;font:1rem system-ui'

    // Later imports use the original entry URL, which stays failed in this document's module map.
    if (navigator.onLine && !history.state?.playerRetry) {
      try {
        history.replaceState({ ...history.state, playerRetry: true }, '')
        setTimeout(() => location.reload(), 1_000)
        return
      } catch {}
    }
    const reload = document.createElement('button')
    reload.textContent = 'Reload'
    reload.style.cssText = 'cursor:pointer;font:inherit;padding:.75rem 1.5rem;border:0;border-radius:.5rem'
    reload.onclick = () => location.reload()
    body.append('Player could not load.', reload)
  }, { once: true })
}
