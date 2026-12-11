// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { CodeBlock } from '../markdown/blocks/CodeBlock'

afterEach(cleanup)

const LONG_LINE = 'x'.repeat(140)
const CODE = Array.from({ length: 30 }, (_, at) => `line ${at + 1} ${LONG_LINE}`).join('\n')

it('opens a code block whole at full size with Copy, and Escape returns focus to its button', async () => {
  render(<CodeBlock code={CODE} language="" isIncomplete={false} />)
  const trigger = screen.getByRole('button', { name: 'Open full size' })

  fireEvent.click(trigger)
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByRole('button', { name: 'Copy' })).toBeTruthy()
  // the full-size copy draws every line and offers neither a fold nor a second expand
  expect(dialog.textContent).toContain('line 30')
  expect(within(dialog).queryByRole('button', { name: /Show all/ })).toBeNull()
  expect(within(dialog).queryByRole('button', { name: 'Open full size' })).toBeNull()

  fireEvent.keyDown(dialog, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.activeElement).toBe(trigger)
  // the inline block stayed mounted, still folded
  expect(screen.getByRole('button', { name: 'Show all 30 lines' })).toBeTruthy()
})

it('offers no full-size view while the fence is still being written', () => {
  render(<CodeBlock code={CODE} language="" isIncomplete />)
  expect(screen.queryByRole('button', { name: 'Open full size' })).toBeNull()
})
