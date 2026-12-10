// @vitest-environment happy-dom

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../ui/tooltip'
import { AgentCatalogRow, type AgentCatalogRowProps } from './AgentCatalogRow'

afterEach(cleanup)

it('opens only the named agent from the keyboard, without expanding when using a row control', async () => {
  const onSetEnabled = vi.fn()
  const row = {
    homepageUrl: 'https://example.com',
    defaultArgs: '',
    defaultEnv: {},
    isDetected: true,
    isEnabled: true,
    isDefault: false,
    cmdOverride: undefined,
    argsOverride: '',
    envOverride: {},
    onSetDefault: vi.fn(),
    onSetEnabled,
    onSaveOverride: vi.fn(),
    onSaveArgs: vi.fn(),
    onSaveEnv: vi.fn()
  } satisfies Omit<AgentCatalogRowProps, 'agentId' | 'label' | 'defaultCmd'>
  const user = userEvent.setup()
  render(
    <TooltipProvider>
      <AgentCatalogRow {...row} agentId="claude" label="Claude" defaultCmd="claude" />
      <AgentCatalogRow {...row} agentId="codex" label="Codex" defaultCmd="codex" />
    </TooltipProvider>
  )

  const availability = screen.getByRole('radiogroup', { name: 'Codex availability' })
  await user.click(within(availability).getByRole('radio', { name: 'Disabled' }))
  expect(onSetEnabled).toHaveBeenCalledWith(false)
  expect(screen.queryByRole('textbox', { name: 'Command' })).toBeNull()

  const toggle = screen.getByRole('button', { name: 'Show Codex details' })
  toggle.focus()
  await user.keyboard('{Enter}')
  expect(screen.getByRole('button', { name: 'Hide Codex details' })).toBe(toggle)
  expect(screen.getByRole('textbox', { name: 'Command' })).toHaveProperty('value', 'codex')

  await user.keyboard(' ')
  expect(screen.getByRole('button', { name: 'Show Codex details' })).toBe(toggle)
  expect(screen.queryByRole('textbox', { name: 'Command' })).toBeNull()
})
