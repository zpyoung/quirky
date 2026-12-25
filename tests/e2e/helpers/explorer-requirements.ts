import type { FrameLocator, Locator } from '@stablyai/playwright-test'
import { expect } from './quirky-app'
import { press } from './system-explorer-panel'

/** The panel looks again every 15 seconds, or once a minute in a hidden window. */
export const NEXT_LOOK = { timeout: 90_000 }

export const requirements = (frame: FrameLocator) =>
  frame.getByRole('region', { name: 'Requirements', exact: true })
export const rowOf = (frame: FrameLocator, scenario: string) =>
  requirements(frame).locator('.row').filter({ hasText: scenario })
export const buttonOf = (frame: FrameLocator, name: string | RegExp) =>
  requirements(frame).getByRole('button', { name, exact: true })
export const read = (frame: FrameLocator) =>
  expect(requirements(frame)).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
export const showOnly = (frame: FrameLocator, filter: 'attention' | 'all' | 'step') =>
  requirements(frame).locator('.filter').selectOption(filter)
/** A line of one block under an open row, by its name. */
export const factIn = (block: Locator, name: string) => block.locator(`dt:text-is("${name}") + dd`)

/** Reads the list from the start, and opens the rows of these scenarios. */
export async function readAgain(frame: FrameLocator, ...scenarios: string[]) {
  const toggle = frame.getByRole('button', { name: 'Requirements', exact: true })
  if ((await toggle.getAttribute('aria-expanded')) === 'true') {
    await press(frame, 'Requirements')
  }
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await press(frame, 'Requirements')
  await read(frame)
  await showOnly(frame, 'all')
  await read(frame)
  for (const scenario of scenarios) {
    await rowOf(frame, scenario).dispatchEvent('click')
    await expect(rowOf(frame, scenario)).toHaveAttribute('aria-expanded', 'true')
  }
}
