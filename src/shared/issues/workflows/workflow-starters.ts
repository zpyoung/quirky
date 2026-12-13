import type { WorkflowDefinition } from './workflow-types'
import { serializeWorkflow } from './workflow-yaml'

export const WORKFLOW_STARTER_IDS = [
  'fix-a-bug',
  'route-to-a-workstream',
  'follow-up-after-merge'
] as const
export type WorkflowStarterId = (typeof WORKFLOW_STARTER_IDS)[number]

export type WorkflowStarter = {
  id: WorkflowStarterId
  name: string
  description: string
  definition: WorkflowDefinition
  yaml: string
}

/** Placeholder the author replaces; validation reports it until a real workstream is named. */
export const WORKFLOW_STARTER_WORKSTREAM_PLACEHOLDER = 'choose-a-workstream'

const FIX_A_BUG: WorkflowDefinition = {
  id: 'fix-a-bug',
  name: 'Fix a bug',
  claimsIssue: true,
  approval: 'ask',
  maxActive: 1,
  trigger: {
    type: 'issue',
    match: { kind: ['bug'], priority: ['high', 'urgent'] },
    acceptAutomationFiled: false
  },
  start: 'fix',
  steps: {
    fix: {
      type: 'action',
      action: 'worktree_run',
      pipeline: 'bug-fix',
      done: 'announce-pr',
      failed: 'end'
    },
    'announce-pr': {
      type: 'issue_action',
      comment: 'Draft PR {{run.pr}} is up',
      next: 'end'
    }
  }
}

const ROUTE_TO_A_WORKSTREAM: WorkflowDefinition = {
  id: 'route-to-a-workstream',
  name: 'Route to a workstream',
  claimsIssue: true,
  approval: 'ask',
  maxActive: 1,
  trigger: {
    type: 'issue',
    match: { kind: ['test_gap'] },
    acceptAutomationFiled: false
  },
  start: 'add-todo',
  steps: {
    'add-todo': {
      type: 'action',
      action: 'feed_workstream',
      workstream: WORKFLOW_STARTER_WORKSTREAM_PLACEHOLDER,
      done: 'end'
    }
  }
}

const FOLLOW_UP_AFTER_MERGE: WorkflowDefinition = {
  id: 'follow-up-after-merge',
  name: 'Follow up after merge',
  claimsIssue: true,
  approval: 'ask',
  maxActive: 1,
  trigger: {
    type: 'issue',
    match: { kind: ['bug'] },
    acceptAutomationFiled: false
  },
  start: 'fix',
  steps: {
    fix: {
      type: 'action',
      action: 'worktree_run',
      pipeline: 'bug-fix',
      done: 'wait-merge',
      failed: 'end'
    },
    'wait-merge': {
      type: 'wait',
      for: 'pr_merged',
      timeout: '14d',
      met: 'file-follow-up',
      notMet: 'end'
    },
    'file-follow-up': {
      type: 'issue_action',
      file: { kind: 'test_gap', title: 'Regression test for {{issue.id}}' },
      next: 'end'
    }
  }
}

function starter(description: string, definition: WorkflowDefinition): WorkflowStarter {
  const id = WORKFLOW_STARTER_IDS.find((candidate) => candidate === definition.id)
  if (!id) {
    throw new Error(`Starter ${definition.id} is not a known starter id`)
  }
  return { id, name: definition.name, description, definition, yaml: serializeWorkflow(definition) }
}

/** The templates offered when a project has no workflows, in the order they are shown. */
export const WORKFLOW_STARTERS: readonly WorkflowStarter[] = [
  starter('bug + high priority → bug-fix pipeline in a worktree', FIX_A_BUG),
  starter('test_gap → todo in a workstream you pick', ROUTE_TO_A_WORKSTREAM),
  starter('wait for the PR to merge → file a test_gap', FOLLOW_UP_AFTER_MERGE)
]

export function workflowStarterById(id: string): WorkflowStarter | null {
  return WORKFLOW_STARTERS.find((candidate) => candidate.id === id) ?? null
}
