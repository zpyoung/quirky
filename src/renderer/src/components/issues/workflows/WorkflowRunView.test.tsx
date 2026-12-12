// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkflowRunView } from './WorkflowRunView'

const client = vi.hoisted(() => ({ issueWorkflowsRunsGet: vi.fn() }))

vi.mock('@/runtime/runtime-issue-workflows-client', () => client)
vi.mock('@/store', () => ({
  useAppStore: (selector: (state: unknown) => unknown) =>
    selector({ issueWorkflowsTargets: {}, selectIssue: () => undefined })
}))
vi.mock('./workflow-editor-target', () => ({ useWorkflowEditorTarget: () => hostTarget }))
vi.mock('./workflow-run-actions', () => ({
  useWorkflowRunActions: () => ({ pendingId: null, error: null }),
  workflowActionErrorText: (failure: unknown) => String(failure)
}))
vi.mock('./WorkflowCancelRunDialog', () => ({ WorkflowCancelRunDialog: () => null }))
vi.mock('./WorkflowRunStepInspector', () => ({
  WorkflowRunStepInspector: ({ step }: { step: { stepId: string } }) => (
    <div data-testid="inspector">{step.stepId}</div>
  )
}))
vi.mock('./WorkflowCanvas', () => ({
  WorkflowCanvas: ({
    selectedNodeId,
    nodeStatus,
    onSelectNode,
    dock
  }: {
    selectedNodeId?: string | null
    nodeStatus?: ReadonlyMap<string, string>
    onSelectNode?: (nodeId: string) => void
    dock?: ReactNode
  }) => (
    <div
      data-testid="canvas"
      data-selected={String(selectedNodeId)}
      data-status={nodeStatus?.get('trigger')}
    >
      <button type="button" onClick={() => onSelectNode?.('trigger')}>
        trigger node
      </button>
      <button type="button" onClick={() => onSelectNode?.('step:trigger')}>
        step node
      </button>
      {dock}
    </div>
  )
}))

const hostTarget = {
  client: { kind: 'local' as const },
  target: { project: 'folder:/work/notes' },
  isFolderProject: true,
  issues: []
}

describe('WorkflowRunView', () => {
  beforeEach(() => {
    client.issueWorkflowsRunsGet.mockReset()
    client.issueWorkflowsRunsGet.mockResolvedValue({
      // SAFETY: only the fields the run view reads are populated
      run: {
        id: 'run-1',
        state: 'active',
        workflowUid: 'uid-1',
        workflowName: 'Odd names',
        workflowRev: 1,
        issueId: 'QRK-7',
        cursorStepId: 'trigger',
        failure: null,
        events: [],
        definition: { claimsIssue: true, steps: { trigger: {} } },
        steps: [{ stepId: 'trigger', state: 'done', output: 'next' }]
      } as never
    })
  })
  afterEach(cleanup)

  it('keeps a step named trigger apart from the trigger node in status and selection', async () => {
    render(
      <WorkflowRunView targetKey="key" runId="run-1" onClose={() => {}} onOpenWorkflow={() => {}} />
    )
    const canvas = await screen.findByTestId('canvas')
    expect(canvas.dataset.status).toBe('done')
    expect(canvas.dataset.selected).toBe('step:trigger')
    expect(screen.getByTestId('inspector').textContent).toBe('trigger')

    fireEvent.click(screen.getByRole('button', { name: 'trigger node' }))
    expect(screen.queryByTestId('inspector')).toBeNull()
    expect(canvas.dataset.selected).toBe('null')

    fireEvent.click(screen.getByRole('button', { name: 'step node' }))
    expect(screen.getByTestId('inspector').textContent).toBe('trigger')
    expect(canvas.dataset.selected).toBe('step:trigger')
  })
})
