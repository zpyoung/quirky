// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  SaveWorkflowResult,
  WorkflowDetail
} from '../../../../../shared/issues/workflows/workflow-run-types'
import type { WorkflowDefinition } from '../../../../../shared/issues/workflows/workflow-types'
import { serializeWorkflow } from '../../../../../shared/issues/workflows/workflow-yaml'
import { WorkflowEditor } from './WorkflowEditor'

const client = vi.hoisted(() => ({
  issueWorkflowsGet: vi.fn(),
  issueWorkflowsMatches: vi.fn(),
  issueWorkflowsRestoreFile: vi.fn(),
  issueWorkflowsSave: vi.fn(),
  issueWorkflowsValidate: vi.fn()
}))

vi.mock('@/runtime/runtime-issue-workflows-client', () => client)
// the step inspector's host lookups are not exercised here
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/runtime-repo-client', () => ({ getRuntimeRepoBaseRefDefault: vi.fn() }))
vi.mock('@/hooks/useDetectedAgents', () => ({ useDetectedAgents: () => ({ detectedIds: null }) }))
vi.mock('@/store', () => ({
  useAppStore: (selector: (state: unknown) => unknown) =>
    selector({ refreshIssueWorkflowsTarget: () => undefined, issueWorkflowsTargets: {} })
}))
vi.mock('./workflow-editor-target', () => ({
  useWorkflowEditorTarget: () => hostTarget
}))
vi.mock('../../flow-canvas/FlowYamlEditor', () => ({
  FlowYamlEditor: ({
    value,
    ariaLabel,
    onChange
  }: {
    value: string
    ariaLabel: string
    onChange: (next: string) => void
  }) => (
    <textarea
      aria-label={ariaLabel}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}))

const hostTarget = {
  client: { kind: 'local' as const },
  target: { project: 'folder:/work/notes' },
  isFolderProject: true,
  issues: []
}

function workflowYaml(name: string): string {
  const definition: WorkflowDefinition = {
    id: 'wf',
    name,
    claimsIssue: true,
    approval: 'ask',
    maxActive: 1,
    trigger: { type: 'issue', match: {}, acceptAutomationFiled: false },
    start: 'tell-me',
    steps: { 'tell-me': { type: 'notify', to: ['desktop'], next: 'end' } }
  }
  return serializeWorkflow(definition)
}

function detailOf(yaml: string, fileState: 'ok' | 'invalid'): WorkflowDetail {
  // SAFETY: only the fields the editor reads are populated
  return { slug: 'wf', liveRev: 1, proposedRev: null, fileState, yaml, proposed: null } as never
}

describe('WorkflowEditor save', () => {
  beforeEach(() => {
    Object.values(client).forEach((mock) => mock.mockReset())
    client.issueWorkflowsValidate.mockResolvedValue({ problems: [] })
  })
  afterEach(cleanup)

  it('keeps text typed while a save is in flight and leaves it unsaved', async () => {
    const original = workflowYaml('Original')
    const submitted = workflowYaml('Submitted')
    const newer = workflowYaml('Typed during save')
    client.issueWorkflowsGet.mockResolvedValue({ workflow: detailOf(original, 'invalid') })
    let finishSave: (result: SaveWorkflowResult) => void = () => undefined
    client.issueWorkflowsSave.mockImplementation(
      () =>
        new Promise<SaveWorkflowResult>((resolve) => {
          finishSave = resolve
        })
    )

    render(
      <WorkflowEditor targetKey="key" workflow="wf" onClose={() => {}} onOpenReview={() => {}} />
    )
    const editor = await screen.findByLabelText<HTMLTextAreaElement>('wf.yaml')

    fireEvent.change(editor, { target: { value: submitted } })
    const save = screen.getByRole('button', { name: 'Save' })
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(save)
    await waitFor(() => expect(client.issueWorkflowsSave).toHaveBeenCalledTimes(1))
    expect(client.issueWorkflowsSave.mock.calls[0][1]).toMatchObject({ yaml: submitted })

    fireEvent.change(editor, { target: { value: newer } })
    await act(async () => finishSave({ status: 'saved', workflow: detailOf(submitted, 'ok') }))

    expect(editor.value).toBe(newer)
    expect(screen.getByRole('button', { name: 'Discard changes' })).toBeTruthy()
  })

  it('marks the draft clean when nothing was typed during the save', async () => {
    const original = workflowYaml('Original')
    const submitted = workflowYaml('Submitted')
    client.issueWorkflowsGet.mockResolvedValue({ workflow: detailOf(original, 'invalid') })
    client.issueWorkflowsSave.mockResolvedValue({
      status: 'saved',
      workflow: detailOf(submitted, 'ok')
    })

    render(
      <WorkflowEditor targetKey="key" workflow="wf" onClose={() => {}} onOpenReview={() => {}} />
    )
    const editor = await screen.findByLabelText<HTMLTextAreaElement>('wf.yaml')

    fireEvent.change(editor, { target: { value: submitted } })
    const save = screen.getByRole('button', { name: 'Save' })
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false))
    await act(async () => {
      fireEvent.click(save)
    })

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull()
    )
    expect(editor.value).toBe(submitted)
  })
})
