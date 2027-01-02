export const quiet = name => name === 'chromium' ? { args: ['--mute-audio'] } :
  name === 'firefox' ? { firefoxUserPrefs: { 'media.volume_scale': '0.0' } } : {}
export const silence = async (target, name) => {
  if (name !== 'webkit') return
  await target.addInitScript(() => {
    const { play } = HTMLMediaElement.prototype
    HTMLMediaElement.prototype.play = function () { this.muted = true; return play.call(this) }
  })
}
