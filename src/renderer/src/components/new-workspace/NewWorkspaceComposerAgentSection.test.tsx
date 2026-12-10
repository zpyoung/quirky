// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import AgentLaunchPicker, { type AgentLaunchPick } from '@/components/agent/AgentLaunchPicker'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { NewWorkspaceComposerAgentSection } from './NewWorkspaceComposerAgentSection'

vi.mock('@/hooks/useDetectedAgents', () => ({
  useDetectedAgents: () => ({ detectedIds: ['codex'], needsServerUpdate: false, refresh: vi.fn() })
}))

afterEach(cleanup)

describe('NewWorkspaceComposerAgentSection agent picker', () => {
  it('offers Blank Terminal because a workspace can start without an agent', () => {
    const onQuickAgentChange = vi.fn()
    render(
      <TooltipProvider>
        <NewWorkspaceComposerAgentSection
          quickAgent="codex"
          onQuickAgentChange={onQuickAgentChange}
          onOpenAgentSettings={vi.fn()}
          createDisabled={false}
          onCreate={vi.fn()}
          advancedOpen={false}
          onToggleAdvanced={vi.fn()}
          selectedRepoConnectionId={null}
        />
      </TooltipProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: /^Codex/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Blank Terminal' }))
    expect(onQuickAgentChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))

    expect(onQuickAgentChange).toHaveBeenCalledWith(null)
  })

  it('discards the previous host’s draft options when the picker target changes', () => {
    const onValueChange = vi.fn()
    const value: AgentLaunchPick = {
      agent: 'codex',
      overrides: { model: 'gpt-5.5', optionValues: { permissionMode: 'ask' } }
    }
    const picker = (target: AgentDetectionTarget) => (
      <TooltipProvider>
        <AgentLaunchPicker
          target={target}
          value={value}
          detectedAgents={['codex']}
          onValueChange={onValueChange}
        />
      </TooltipProvider>
    )
    const { rerender } = render(picker({ kind: 'local' }))
    fireEvent.click(screen.getByRole('button', { name: /^Codex/ }))
    rerender(picker({ kind: 'ssh', connectionId: 'another-host' }))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onValueChange).toHaveBeenCalledWith({ agent: 'codex' })
  })
})
