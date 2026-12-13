// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IssueRecord } from '../../../../../shared/issues/issue-types'
import type { WorkflowDryRun } from '../../../../../shared/issues/workflows/workflow-run-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { WorkflowTestPanel } from './WorkflowTestPanel'

const { issueWorkflowsTest } = vi.hoisted(() => ({
  issueWorkflowsTest: vi.fn<(...args: unknown[]) => Promise<WorkflowDryRun>>()
}))

vi.mock('@/runtime/runtime-issue-workflows-client', () => ({ issueWorkflowsTest }))

// the popover and command list need pointer and layout APIs happy-dom lacks
vi.mock('@/components/ui/popover', () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PopoverTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}))
vi.mock('@/components/ui/command', () => ({
  Command: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CommandEmpty: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CommandGroup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CommandInput: () => <input />,
  CommandList: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CommandItem: ({ children, onSelect }: { children: React.ReactNode; onSelect: () => void }) => (
    <button type="button" onClick={onSelect}>
      {children}
    </button>
  )
}))

type Deferred = {
  resolve: (value: WorkflowDryRun) => void
  reject: (reason: unknown) => void
}

function makeIssue(id: string, title: string): IssueRecord {
  // SAFETY: only the fields the picker reads are populated
  return { uid: `uid-${id}`, id, title, status: 'todo' } as unknown as IssueRecord
}

function dryRun(guard: string, stepId: string): WorkflowDryRun {
  return {
    winner: null,
    alsoRuns: [],
    skip: null,
    guard,
    path: [{ stepId, output: 'next', explanation: `${stepId} runs` }],
    approval: null,
    cap: '',
    hold: null
  }
}

const first = makeIssue('QRK-1', 'First issue')
const second = makeIssue('QRK-2', 'Second issue')
const client: RuntimeClientTarget = { kind: 'local' }
const target = { project: 'folder:/work/notes' }

describe('WorkflowTestPanel overlapping runs', () => {
  let pending: Deferred[]

  beforeEach(() => {
    pending = []
    issueWorkflowsTest.mockReset()
    issueWorkflowsTest.mockImplementation(
      () =>
        new Promise<WorkflowDryRun>((resolve, reject) => {
          pending.push({ resolve, reject })
        })
    )
  })
  afterEach(cleanup)

  function renderPanel(onPath: (path: WorkflowDryRun['path'] | null) => void): {
    unmount: () => void
  } {
    return render(
      <WorkflowTestPanel
        client={client}
        target={target}
        workflow="wf"
        yaml=""
        definition={null}
        issues={[first, second]}
        onPath={onPath}
        onClose={() => {}}
      />
    )
  }

  it('shows only the latest run when an older one settles last', async () => {
    const onPath = vi.fn()
    renderPanel(onPath)

    fireEvent.click(screen.getByText('First issue'))
    fireEvent.click(screen.getByText('Second issue'))
    expect(pending).toHaveLength(2)

    await act(async () => pending[1].resolve(dryRun('guard-second', 'second-step')))
    await act(async () => pending[0].resolve(dryRun('guard-first', 'first-step')))

    expect(screen.getByText('guard-second')).toBeTruthy()
    expect(screen.queryByText('guard-first')).toBeNull()
    expect(onPath).toHaveBeenCalledTimes(1)
    expect(onPath).toHaveBeenLastCalledWith([
      { stepId: 'second-step', output: 'next', explanation: 'second-step runs' }
    ])
  })

  it('ignores the error of a run that was superseded', async () => {
    const onPath = vi.fn()
    renderPanel(onPath)

    fireEvent.click(screen.getByText('First issue'))
    fireEvent.click(screen.getByText('Second issue'))

    await act(async () => pending[1].resolve(dryRun('guard-second', 'second-step')))
    await act(async () => pending[0].reject(new Error('stale failure')))

    expect(screen.queryByText('stale failure')).toBeNull()
    expect(screen.getByText('guard-second')).toBeTruthy()
    expect(onPath).not.toHaveBeenCalledWith(null)
  })

  it('does not report a path after the panel unmounts', async () => {
    const onPath = vi.fn()
    const { unmount } = renderPanel(onPath)

    fireEvent.click(screen.getByText('First issue'))
    unmount()
    await act(async () => pending[0].resolve(dryRun('guard-first', 'first-step')))

    expect(onPath).not.toHaveBeenCalled()
  })
})
