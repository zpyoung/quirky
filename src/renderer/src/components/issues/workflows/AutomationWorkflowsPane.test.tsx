// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AutomationWorkflowsPane } from './AutomationWorkflowsPane'

vi.mock('@/runtime/runtime-issue-workflows-client', () => ({
  issueWorkflowsArchive: vi.fn(),
  issueWorkflowsReorder: vi.fn(),
  issueWorkflowsRestore: vi.fn(),
  issueWorkflowsSetEnabled: vi.fn(),
  issueWorkflowsConflictReason: () => null
}))
vi.mock('@/store', () => ({
  useAppStore: (selector: (state: unknown) => unknown) =>
    selector({ refreshIssueWorkflowsTarget: () => undefined })
}))
vi.mock('./workflow-editor-target', () => ({ useWorkflowEditorTarget: () => null }))

describe('AutomationWorkflowsPane archived workflows', () => {
  afterEach(cleanup)

  it('opens an archived workflow read only instead of in the editor', () => {
    const onOpenEditor = vi.fn()
    const onOpenArchived = vi.fn()
    // SAFETY: only the fields the archived row reads are populated
    const archived = [
      { uid: 'uid-1', slug: 'old-flow', name: 'Old flow', triggerSummary: 'Bugs' }
    ] as never

    render(
      <AutomationWorkflowsPane
        targetKey="key"
        workflows={[]}
        archived={archived}
        onOpenEditor={onOpenEditor}
        onOpenArchived={onOpenArchived}
        onOpenReview={() => {}}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Archived/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Runs and revisions' }))

    expect(onOpenArchived).toHaveBeenCalledWith('old-flow')
    expect(onOpenEditor).not.toHaveBeenCalled()
  })
})
