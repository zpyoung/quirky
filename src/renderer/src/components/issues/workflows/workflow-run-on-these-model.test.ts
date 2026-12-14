import { describe, expect, it } from 'vitest'
import type {
  CapSummary,
  PinnedPlan,
  WorkflowRunPreview
} from '../../../../../shared/issues/workflows/workflow-run-types'
import {
  approvedPlanSummaries,
  defaultTickedIssues,
  summarizeRunOnThese
} from './workflow-run-on-these-model'

function plan(summary: string): PinnedPlan {
  return {
    action: 'worktree_run',
    pipelineId: null,
    pipelineRev: null,
    pipelineHash: null,
    pipelineName: null,
    repoId: null,
    baseRef: null,
    workspaceKey: null,
    orchestratorAgent: null,
    orchestratorModel: null,
    workstreamId: null,
    botId: null,
    summary,
    hash: `hash-${summary}`
  }
}

function preview(issueId: string, overrides: Partial<WorkflowRunPreview> = {}): WorkflowRunPreview {
  return {
    issueId,
    title: issueId,
    priority: 'high',
    matchesNow: true,
    startable: true,
    blockedBy: null,
    heldBy: null,
    branch: null,
    stepId: 'fix',
    plan: plan('Worktree run · bug-fix'),
    ...overrides
  }
}

const FULL: CapSummary = { workflowActive: 2, workflowMax: 2, hostActive: 3, hostMax: 4 }

describe('summarizeRunOnThese', () => {
  it('queues every ticked issue when the workflow has no free slot', () => {
    const ticked = [preview('QRK-233'), preview('QRK-229'), preview('QRK-227')]
    expect(summarizeRunOnThese(ticked, FULL)).toEqual({
      selected: 3,
      startNow: 0,
      waiting: 3,
      heldForBranch: 0
    })
  })

  it('starts as many as both the workflow and the host have room for', () => {
    const ticked = [preview('QRK-1'), preview('QRK-2'), preview('QRK-3')]
    const cap = { workflowActive: 0, workflowMax: 5, hostActive: 3, hostMax: 4 }
    expect(summarizeRunOnThese(ticked, cap)).toMatchObject({ startNow: 1, waiting: 2 })
  })

  it('counts an issue held for its branch as neither starting nor waiting in line', () => {
    const ticked = [preview('QRK-1'), preview('QRK-221', { heldBy: 'branch' })]
    const cap = { workflowActive: 0, workflowMax: 5, hostActive: 0, hostMax: 5 }
    expect(summarizeRunOnThese(ticked, cap)).toEqual({
      selected: 2,
      startNow: 1,
      waiting: 0,
      heldForBranch: 1
    })
  })
})

describe('defaultTickedIssues', () => {
  it('leaves out issues that are blocked or filed from an unmerged branch', () => {
    const items = [
      preview('QRK-1'),
      preview('QRK-221', { heldBy: 'branch' }),
      preview('QRK-3', { startable: false, blockedBy: 'another run holds it' })
    ]
    expect([...defaultTickedIssues(items)]).toEqual(['QRK-1'])
  })
})

describe('approvedPlanSummaries', () => {
  it('lists each distinct plan once', () => {
    const ticked = [
      preview('QRK-1'),
      preview('QRK-2'),
      preview('QRK-3', { plan: plan('Feed workstream · Test gaps') })
    ]
    expect(approvedPlanSummaries(ticked)).toEqual([
      'Worktree run · bug-fix',
      'Feed workstream · Test gaps'
    ])
  })
})
