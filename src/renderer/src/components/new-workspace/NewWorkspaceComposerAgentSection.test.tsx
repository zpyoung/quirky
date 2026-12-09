// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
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
    fireEvent.click(screen.getByRole('button', { name: 'Blank Terminal', exact: true }))
    expect(onQuickAgentChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Done', exact: true }))

    expect(onQuickAgentChange).toHaveBeenCalledWith(null)
  })
})
