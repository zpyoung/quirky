import { SAMPLE_WORKFLOW_YAML } from '../../../plugins/issues/src/ui/editor/rule-source'
import { parseWorkflowYaml } from '../../../plugins/issues/src/workflows/workflow-yaml'
import type {
  WorkflowDetail,
  WorkflowEvent,
  WorkflowRevisionStatus,
  WorkflowRunDetail
} from '../../../plugins/issues/src/workflows/workflow-run-types'

import { previewIssueTitle } from '../issue-samples'

export const workflowId = 'annotate'
export const workflowRunId = 'run-preview-1'

export function createIssueWorkflows(
  projectKey: string,
  populated: boolean,
  now: number,
  proposal: boolean
) {
  const yaml = SAMPLE_WORKFLOW_YAML
  const { definition, problems } = parseWorkflowYaml(workflowId, yaml)
  if (!definition) {
    throw new Error('The bundled annotate workflow fixture is invalid.')
  }
  const workflow: WorkflowDetail = {
    uid: 'workflow-preview-1',
    slug: workflowId,
    name: 'Annotate a new bug',
    position: 0,
    enabled: true,
    archivedAt: null,
    pausedReason: null,
    claimsIssue: false,
    approval: 'ask',
    maxActive: 1,
    active: 0,
    liveRev: 1,
    proposedRev: null,
    fileState: 'ok',
    matchesToday: 1,
    triggerSummary: 'When a bug is filed',
    revisions: [{ rev: 1, status: 'live' }],
    yaml,
    definition,
    problems,
    proposed: null
  }
  if (populated && proposal) {
    workflow.proposedRev = 2
    workflow.revisions?.push({ rev: 2, status: 'proposed' })
    workflow.proposed = {
      rev: 2,
      yaml: yaml.replace(
        'Please include reproduction steps.',
        'Please include steps and your Quirky version.'
      ),
      contentHash: 'b'.repeat(64),
      author: { kind: 'agent', tool: 'Codex', model: null, session: {} },
      proposesEnable: false,
      createdAt: now - 3600_000
    }
  }
  const event: WorkflowEvent = {
    id: 1,
    projectKey,
    issueUid: 'issue-1',
    issueId: 'QRK-1',
    runId: workflowRunId,
    workflowUid: workflow.uid,
    stepId: 'annotate',
    at: now - 60_000,
    kind: 'step-failed',
    actor: { kind: 'human' },
    summary: 'Could not add the reproduction note.',
    data: null
  }
  const run: WorkflowRunDetail = {
    id: workflowRunId,
    workflowUid: workflow.uid,
    workflowName: workflow.name,
    workflowRev: 1,
    issueId: 'QRK-1',
    issueTitle: previewIssueTitle,
    origin: 'automatic',
    claiming: false,
    state: 'failed',
    holds: [],
    stateReason: event.summary,
    cursorStepId: 'annotate',
    stepIndex: 0,
    stepCount: 1,
    queuePosition: null,
    offer: null,
    needsAttention: null,
    failure: { stepId: 'annotate', reason: event.summary },
    resource: null,
    guard: null,
    createdAt: now - 120_000,
    updatedAt: event.at,
    definition,
    steps: [
      {
        stepId: 'annotate',
        kind: 'issue_action',
        state: 'failed',
        output: 'failed',
        outputReason: event.summary,
        needsAttention: null,
        plan: null,
        resource: null,
        result: { error: event.summary },
        waitUntil: null,
        attempts: [
          {
            attempt: 1,
            startedAt: now - 120_000,
            endedAt: event.at,
            outcome: 'failed',
            reason: event.summary
          }
        ]
      }
    ],
    events: [event]
  }
  let hasWorkflow = populated
  let pendingApproval = populated
  let paused = false
  let version = 0
  let hostMaxActive = 1
  const settings = () => ({ paused, hostMaxActive, activeOnHost: 0, heldByPause: 0, version })
  return {
    settings,
    pendingCount: () => (workflow.proposed ? 1 : 0),
    configure(input: { paused?: boolean; hostMaxActive?: number }) {
      paused = input.paused ?? paused
      hostMaxActive = input.hostMaxActive ?? hostMaxActive
      version++
      return settings()
    },
    invoke(name: string, input: Record<string, unknown>): unknown {
      switch (name) {
        case 'approval.list':
          return pendingApproval
            ? [
                {
                  consumer: 'quirky.workstreams',
                  operationId: 'link-qrk-1',
                  revision: 1,
                  expiresAt: now + 3_600_000,
                  digest: 'preview-approval',
                  payload: { issueId: 'QRK-1', change: 'Link reproduction work' }
                }
              ]
            : []
        case 'approval.decide':
          pendingApproval = false
          return { status: input.approve ? 'approved' : 'refused' }
        case 'workflow.starters':
          return [{ id: workflowId, name: workflow.name, yaml }]
        case 'workflow.list':
          return {
            workflows:
              hasWorkflow && Boolean(workflow.archivedAt) === Boolean(input.archived)
                ? [workflow]
                : []
          }
        case 'workflow.get':
          if (input.workflow !== workflow.slug) {
            return undefined
          }
          if (input.rev === 1 && workflow.liveRev !== 1) {
            return { workflow: { ...workflow, yaml, definition } }
          }
          return { workflow }
        case 'workflow.save': {
          if (typeof input.yaml !== 'string') {
            return undefined
          }
          const slug =
            typeof input.workflow === 'string'
              ? input.workflow
              : (/^id:\s*([\w-]+)/m.exec(input.yaml)?.[1] ?? workflowId)
          const parsed = parseWorkflowYaml(slug, input.yaml)
          if (!parsed.definition || parsed.problems.length) {
            return undefined
          }
          const rev = hasWorkflow
            ? Math.max(workflow.liveRev ?? 0, workflow.proposedRev ?? 0) + 1
            : 1
          workflow.revisions = [
            ...(hasWorkflow
              ? (workflow.revisions ?? []).map((entry) => {
                  const status: WorkflowRevisionStatus =
                    entry.status === 'live' ? 'superseded' : entry.status
                  return { ...entry, status }
                })
              : []),
            { rev, status: 'live' }
          ]
          hasWorkflow = true
          workflow.slug = slug
          workflow.name = parsed.definition.name
          workflow.yaml = input.yaml
          workflow.definition = parsed.definition
          workflow.liveRev = rev
          workflow.proposedRev = null
          workflow.proposed = null
          return { status: 'saved', workflow }
        }
        case 'workflow.review': {
          const proposed = workflow.proposed
          if (
            !proposed ||
            input.rev !== proposed.rev ||
            input.contentHash !== proposed.contentHash
          ) {
            return undefined
          }
          const accepted = input.decision === 'accept'
          if (accepted) {
            const parsed = parseWorkflowYaml(workflowId, proposed.yaml)
            if (!parsed.definition) {
              return undefined
            }
            workflow.liveRev = proposed.rev
            workflow.yaml = proposed.yaml
            workflow.definition = parsed.definition
          }
          workflow.revisions = [
            { rev: 1, status: accepted ? 'superseded' : 'live' },
            { rev: proposed.rev, status: accepted ? 'live' : 'rejected' }
          ]
          workflow.proposed = null
          workflow.proposedRev = null
          return { workflow }
        }
        case 'workflow.setEnabled':
          workflow.enabled = input.enabled === true
          return { workflow }
        case 'workflow.archive':
        case 'workflow.restore':
          workflow.archivedAt = name === 'workflow.archive' ? now : null
          return { workflow }
        case 'workflow.validate':
          return parseWorkflowYaml(String(input.workflow ?? workflowId), String(input.yaml))
        case 'workflow.matches':
          return { issues: populated ? ['QRK-1'] : [] }
        case 'workflow.preview':
          return {
            workflowRev: workflow.liveRev,
            items:
              Array.isArray(input.issues) && input.issues.includes('QRK-1')
                ? [
                    {
                      issueId: 'QRK-1',
                      title: previewIssueTitle,
                      priority: 'high',
                      matchesNow: true,
                      startable: false,
                      blockedBy: 'No start-work step in this rule.',
                      heldBy: null,
                      branch: null,
                      stepId: null,
                      plan: null
                    }
                  ]
                : [],
            capSummary: {
              workflowActive: 0,
              workflowMax: workflow.maxActive,
              hostActive: 0,
              hostMax: hostMaxActive
            }
          }
        case 'workflow.restoreFile':
          return { workflow }
        case 'workflow.options':
          return {
            pipelines: [],
            repos: [],
            agents: [],
            workstreams: [],
            bots: [],
            unavailable: []
          }
        case 'workflow.runs.list':
          return {
            runs: populated ? [run] : [],
            recent: populated ? run.events : [],
            beforeRunId: null,
            beforeEventId: null
          }
        case 'workflow.runs.get':
          return input.runId === workflowRunId ? { run } : undefined
        case 'workflow.runs.retry':
          run.state = 'done'
          run.failure = null
          run.stateReason = 'Added the reproduction note.'
          run.updatedAt = now
          run.steps = run.steps.map((step) => ({
            ...step,
            state: 'done',
            output: 'next',
            outputReason: null,
            result: null,
            attempts: [
              ...step.attempts,
              { attempt: 2, startedAt: now, endedAt: now, outcome: 'done', reason: null }
            ]
          }))
          run.events.unshift({
            ...event,
            id: 2,
            at: now,
            kind: 'run-done',
            summary: run.stateReason
          })
          return { run }
        default:
          return undefined
      }
    }
  }
}
