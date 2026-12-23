import { expect, it } from 'vite-plus/test'

/** Opens the settings of a player in a frame that is allowed `allow`, and reads the names of their rows. */
const settingsIn = async (allow: string) => {
  const frame = document.createElement('iframe')
  frame.allow = allow
  frame.srcdoc = `<script>globalThis.__vitest_browser_runner__ ||= { wrapDynamicImport: (load) => load() }</script>
    <script type="module" src="/tests/lib/react/sound-output-frame.ts"></script>`
  document.body.append(frame)
  const button = () => frame.contentDocument?.querySelector<HTMLElement>('button.settings')
  const rows = () => [...frame.contentDocument!.querySelectorAll('.popover > div')].map(row => row.firstElementChild?.textContent)
  await expect.poll(() => !!button()).toBe(true)
  button()!.click()
  await expect.poll(rows).toContain('Playback speed')
  return rows
}

it('offers another sound output in a frame only if the page around it lets it ask for one', async () => {
  // Firefox asks for the output itself
  const [needed, other] = 'selectAudioOutput' in navigator.mediaDevices
    ? ['speaker-selection', 'microphone'] : ['microphone', 'speaker-selection']
  const allowed = await settingsIn(`${needed}; ${other} 'none'`)
  const refused = await settingsIn(`${needed} 'none'; ${other}`)
  await expect.poll(refused).not.toContain('Sound output')
  expect(allowed()).toContain('Sound output')
})
