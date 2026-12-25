import '../../src/app/style.css'

import { expect, it } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'
import { render } from 'vitest-browser-react'

import { Button } from '../../src/app/controls'
import { LabelsProvider } from '../../src/lib/react/labels'
import { MenuSwitch } from '../../src/lib/react/components/menu'

// Safari refuses the volume normalizer, and its row was drawn over the first one of the menu
it('leaves a row of the player that is unavailable in its place', async () => {
  const { container } = await render(<LabelsProvider><MenuSwitch label="Normalize volume" on={false} available={false} onChange={() => {}} /></LabelsProvider>)
  expect(getComputedStyle(container.querySelector('[role=switch]')!).position).toBe('static')
})

it.each([
  ['primary', 'rgb(255, 0, 51)'],
  ['secondary', 'rgb(56, 56, 56)'],
  ['add', 'rgb(51, 51, 51)'],
  ['pressed', 'rgba(0, 0, 0, 0)']
])('shows a button of the kind %s in its own colour under the mouse', async (kind, colour) => {
  const { container } = await render(<div className="player-app"><div className="library toolbar">
    <Button className={kind} aria-pressed={kind === 'pressed'}>Open files</Button>
  </div></div>)
  const button = container.querySelector('button')!
  await userEvent.hover(button)
  await expect.poll(() => button.matches(':hover') && button.getAnimations().length === 0 && getComputedStyle(button).backgroundColor).toBe(colour)
})
