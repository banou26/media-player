import { execFileSync } from 'node:child_process'

/**
 * Real Chrome from the system, because playwright's own browser download does not work on NixOS.
 * Falling through to undefined lets CI use playwright's download, where that does work.
 */
export const findChrome = () => {
  if (process.env.MEDIA_PLAYER_CHROME) return process.env.MEDIA_PLAYER_CHROME
  for (const binary of ['google-chrome-stable', 'google-chrome', 'chromium']) {
    try {
      const path = execFileSync('sh', ['-c', `command -v ${binary}`], { encoding: 'utf8' }).trim()
      if (path) return path
    } catch {}
  }
  return undefined
}
