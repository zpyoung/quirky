import type { FrameLocator } from '@stablyai/playwright-test'
import { expect } from './quirky-app'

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
