import '../../src/app/style.css'

import { expect, it } from 'vite-plus/test'
import { render } from 'vitest-browser-react'

import { LabelsProvider } from '../../src/lib/react/labels'
import { MenuSwitch } from '../../src/lib/react/components/menu'

// Safari refuses the volume normalizer, and its row was drawn over the first one of the menu
it('leaves a row of the player that is unavailable in its place', async () => {
  const { container } = await render(<LabelsProvider><MenuSwitch label="Normalize volume" on={false} available={false} onChange={() => {}} /></LabelsProvider>)
  expect(getComputedStyle(container.querySelector('[role=switch]')!).position).toBe('static')
})
