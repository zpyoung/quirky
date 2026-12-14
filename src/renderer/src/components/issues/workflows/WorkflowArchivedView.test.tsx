// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkflowArchivedView } from './WorkflowArchivedView'

const client = vi.hoisted(() => ({
  issueWorkflowsGet: vi.fn(),
  issueWorkflowsRunsList: vi.fn()
}))

vi.mock('@/runtime/runtime-issue-workflows-client', () => client)
const storeState = vi.hoisted(() => ({ runs: 0 }))
vi.mock('@/store', () => ({
  useAppStore: (selector: (state: unknown) => unknown) =>
    selector({ issueWorkflowsTargets: { key: { runs: storeState.runs } } })
}))
vi.mock('./workflow-editor-target', () => ({ useWorkflowEditorTarget: () => hostTarget }))
vi.mock('./workflow-run-actions', () => ({
  useWorkflowRunActions: () => ({ pendingId: null, error: null }),
  workflowActionErrorText: (failure: unknown) => String(failure)
}))
vi.mock('./WorkflowCanvas', () => ({
  WorkflowCanvas: ({ readOnly, onSelectNode }: { readOnly?: boolean; onSelectNode?: unknown }) => (
    <div
      data-testid="canvas"
      data-read-only={String(readOnly)}
      data-selectable={String(onSelectNode !== undefined)}
    />
  )
}))

const hostTarget = {
  client: { kind: 'local' as const },
  target: { project: 'folder:/work/notes' },
  isFolderProject: true,
  issues: [{ id: 'QRK-7', title: 'Fix the login bug' }]
}

function detailOf(rev: number, revisions?: unknown): unknown {
  return {
    slug: 'old-flow',
    name: 'Old flow',
    liveRev: 2,
    definition: { claimsIssue: true },
    rev,
    ...(revisions === undefined ? {} : { revisions })
  }
}

describe('WorkflowArchivedView', () => {
  beforeEach(() => {
    Object.values(client).forEach((mock) => mock.mockReset())
    storeState.runs = 0
    client.issueWorkflowsGet.mockImplementation(
      async (_client: unknown, params: { rev?: number }) => ({
        workflow: detailOf(params.rev ?? 2)
      })
    )
    client.issueWorkflowsRunsList.mockResolvedValue({
      runs: [],
      // SAFETY: only the fields the Recent pane reads are populated
      recent: [
        {
          id: 1,
          kind: 'run-done',
          issueId: 'QRK-7',
          runId: 'run-1',
          summary: 'Finished the fix',
          at: Date.now()
        }
      ] as never
    })
  })
  afterEach(cleanup)

  it('shows the runs of an archived workflow with no way to edit or save it', async () => {
    const onOpenRun = vi.fn()
    render(
      <WorkflowArchivedView
        targetKey="key"
        workflow="old-flow"
        onClose={() => {}}
        onOpenRun={onOpenRun}
      />
    )

    expect(await screen.findByText('Old flow')).toBeTruthy()
    expect(screen.getByText('Archived, read only')).toBeTruthy()
    expect(client.issueWorkflowsRunsList.mock.calls[0][1]).toMatchObject({ workflow: 'old-flow' })

    fireEvent.click(await screen.findByRole('button', { name: /Fix the login bug/ }))
    expect(onOpenRun).toHaveBeenCalledWith('run-1')

    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('draws each revision on a canvas that cannot be edited or selected', async () => {
    render(
      <WorkflowArchivedView
        targetKey="key"
        workflow="old-flow"
        onClose={() => {}}
        onOpenRun={() => {}}
      />
    )
    await screen.findByText('Old flow')

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Revisions' }), { button: 0 })
    fireEvent.click(await screen.findByRole('button', { name: 'Rev 1' }))

    await waitFor(() =>
      expect(client.issueWorkflowsGet.mock.calls.some(([, params]) => params.rev === 1)).toBe(true)
    )
    const canvas = await screen.findByTestId('canvas')
    expect(canvas.dataset.readOnly).toBe('true')
    expect(canvas.dataset.selectable).toBe('false')
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('reloads the runs when the workflow runs refresh stamp changes', async () => {
    const props = { targetKey: 'key', workflow: 'old-flow', onClose: () => {}, onOpenRun: () => {} }
    const { rerender } = render(<WorkflowArchivedView {...props} />)
    await screen.findByText('Old flow')
    await waitFor(() => expect(client.issueWorkflowsRunsList).toHaveBeenCalledTimes(1))

    storeState.runs = 1
    rerender(<WorkflowArchivedView {...props} />)

    await waitFor(() => expect(client.issueWorkflowsRunsList).toHaveBeenCalledTimes(2))
  })

  it('offers a proposal rejected by archiving as a revision and opens it read only', async () => {
    const stored = [
      { rev: 1, status: 'superseded' },
      { rev: 2, status: 'live' },
      { rev: 3, status: 'rejected' }
    ]
    client.issueWorkflowsGet.mockImplementation(
      async (_client: unknown, params: { rev?: number }) => ({
        workflow: detailOf(params.rev ?? 2, stored)
      })
    )
    render(
      <WorkflowArchivedView
        targetKey="key"
        workflow="old-flow"
        onClose={() => {}}
        onOpenRun={() => {}}
      />
    )
    await screen.findByText('Old flow')

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Revisions' }), { button: 0 })
    fireEvent.click(await screen.findByRole('button', { name: 'Rev 3 (rejected)' }))

    await waitFor(() =>
      expect(client.issueWorkflowsGet.mock.calls.some(([, params]) => params.rev === 3)).toBe(true)
    )
    expect((await screen.findByTestId('canvas')).dataset.readOnly).toBe('true')
  })

  it('lists revisions 1 to the live one when the host does not send the stored list', async () => {
    render(
      <WorkflowArchivedView
        targetKey="key"
        workflow="old-flow"
        onClose={() => {}}
        onOpenRun={() => {}}
      />
    )
    await screen.findByText('Old flow')

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Revisions' }), { button: 0 })

    expect(await screen.findByRole('button', { name: 'Rev 2' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Rev 1' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Rev 3' })).toBeNull()
  })
})
