/**
 * Firefox has one window in front, and every test file has a window of its own. A press in another file's window blurs
 * this one, which closes the player's menus (Firefox 153, 2026-12-23). A blur that a test makes itself still arrives.
 */
window.addEventListener('blur', event => {
  if (event.isTrusted && event.target === window) event.stopImmediatePropagation()
}, true)
