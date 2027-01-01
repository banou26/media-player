import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import MediaPlayer from '../../../src/lib/react/video-player'
import { createFakeRemoteMedia } from './remote-media.fixture'

const containers: HTMLElement[] = []
afterEach(() => {
  while (containers.length) containers.pop()!.remove()
})

const sized = () => {
  const container = document.createElement('div')
  container.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 960px; height: 540px;'
  document.body.append(container)
  containers.push(container)
  return { container }
}

const setInputValue = (input: HTMLInputElement, value: string) => {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  if (descriptor?.set) Reflect.apply(descriptor.set, input, [value])
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('subtitle options UI', () => {
  it('supports direct numeric delay input, clamping, dialogue font override, and file picker upload', async () => {
    const media = createFakeRemoteMedia({ duration: 120 })
    const onExternalSubtitleDrop = vi.fn()
    const screen = await render(
      <MediaPlayer
        media={media}
        onExternalSubtitleDrop={onExternalSubtitleDrop}
        externalSubtitles={[
          { id: 'en', language: 'en', label: 'English', format: 'srt', content: '1\n00:00:05,000 --> 00:00:10,000\nHello cue\n' },
        ]}
      />,
      sized(),
    )

    await expect.poll(() => !!screen.container.querySelector('button.subtitles')).toBe(true)
    screen.container.querySelector<HTMLElement>('button.subtitles')!.click()
    await expect.poll(() => !!screen.container.querySelector('.add-subtitle-file')).toBe(true)

    // Pick a local .srt file via the hidden <input type="file">, even after window blur closes the popover.
    const fileInput = screen.container.querySelector<HTMLInputElement>('input.subtitle-file-input')!
    window.dispatchEvent(new Event('blur'))
    await expect.poll(() => screen.container.querySelector('.popover')).toBeNull()
    expect(fileInput.isConnected).toBe(true)
    const picked = new File(['1\n00:00:01,000 --> 00:00:20,000\nPicked cue\n'], 'Picked.en.srt', { type: 'application/x-subrip' })
    const dt = new DataTransfer()
    dt.items.add(picked)
    Object.defineProperty(fileInput, 'files', { value: dt.files, configurable: true })
    fileInput.dispatchEvent(new Event('change', { bubbles: true }))

    await expect.poll(() => onExternalSubtitleDrop).toHaveBeenCalledTimes(1)
    media.advanceTo(2)
    await expect.poll(() => screen.container.querySelector('.subtitle-cue-line')?.textContent).toBe('Picked cue')

    // Re-open subtitle settings and test direct numeric delay + clamping + dialogue font preset.
    screen.container.querySelector<HTMLElement>('button.subtitles')!.click()
    await expect.poll(() => !!screen.container.querySelector('button.subtitle-options-btn')).toBe(true)
    screen.container.querySelector<HTMLElement>('button.subtitle-options-btn')!.click()
    await expect.poll(() => !!screen.container.querySelector('.popover.subtitle-settings')).toBe(true)

    const delayInput = screen.container.querySelector<HTMLInputElement>('.popover.subtitle-settings .offset-input')!
    expect(getComputedStyle(delayInput).fontSize).toBe('16px')
    setInputValue(delayInput, '-1.5')
    await expect.poll(() => screen.container.querySelector('.offset-readout')?.textContent).toBe('-1.5s')

    setInputValue(delayInput, '999')
    delayInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await expect.poll(() => screen.container.querySelector('.offset-readout')?.textContent).toBe('+300.0s')

    // Reset offset to 0 so the cue box is visible again before verifying the font CSS variable.
    setInputValue(delayInput, '0')
    await expect.poll(() => screen.container.querySelector('.offset-readout')?.textContent).toBe('0.0s')

    const gandhiBtn = [...screen.container.querySelectorAll<HTMLButtonElement>('.popover.subtitle-settings .sub-pill')]
      .find((button) => button.textContent === 'Gandhi Sans')!
    gandhiBtn.click()
    await expect.poll(() => gandhiBtn.getAttribute('aria-pressed')).toBe('true')
    await expect.poll(() => {
      const box = screen.container.querySelector<HTMLElement>('.subtitle-cues-box')
      return box?.style.getPropertyValue('--mp-sub-font') ?? ''
    }).toContain('Gandhi Sans')
  })
})
