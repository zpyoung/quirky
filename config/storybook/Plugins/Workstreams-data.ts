import { z } from 'zod'
import type { StoryEnvironment } from '../environment'

export const projectKey = 'folder:storybook-atlas'
export const workstreamId = 'release-readiness'
export const decisionId = 'confirm-rollout'
export const scenarios = [
  'active',
  'empty',
  'decisions',
  'archive',
  'detail',
  'sessions',
  'stages',
  'stage-busy',
  'stage-failure',
  'read-only',
  'resources',
  'resource-retry',
  'resource-target',
  'approval',
  'approval-refused',
  'no-grant',
  'loading',
  'progress-unavailable',
  'close-preview'
] as const
export type Scenario = (typeof scenarios)[number]

const checkedAt = Date.UTC(2026, 11, 21, 14)
const member = {
  memberKey: 'atlas-web',
  label: 'Atlas web',
  hostId: 'local',
  workspaceId: 'atlas-web-release',
  isFolder: false,
  branch: 'release/readiness'
}
const coordinator = { role: 'orchestrator', agent: 'Claude', sessionId: 'atlas-coordinator' }
const reviewer = {
  role: 'worker',
  agent: 'Codex',
  sessionId: 'atlas-review',
  memberKey: member.memberKey
}
type Todo = { id: string; state: string; text: string; updatedAt: number }
type Decision = {
  id: string
  state: 'waiting-on-you' | 'settled'
  question: string
  approvalId: string
  requestedAt: number
  options: { id: string; label: string }[]
  answerOptionId?: string
  answeredBy?: string
}
type Workstream = {
  id: string
  name: string
  status: 'active' | 'stopped' | 'archived'
  lifecycleEpoch: number
  revision: number
  goal: string
  ownerHostId?: string
  orchestratorSessionId: string | null
  liaisonSessionId?: string | null
  stopReason?: string
  tracker?: { id: string; namespace: string }
  summary?: { stand: string; next: string; updatedAt: number }
  members: (typeof member)[]
  sessions: (typeof coordinator & { memberKey?: string; stoppedAt?: number })[]
  todos: Todo[]
  rules: { text: string }[]
  decisions: Decision[]
  activity?: { summary: string; payload: { completion: boolean } }[]
}
const definition = {
  id: 'release-checks',
  name: 'Release checks',
  defaultFor: [],
  stages: [
    { id: 'prepare', name: 'Prepare release' },
    { id: 'review', name: 'Review rollout' }
  ]
}
const input = z.object({
  view: z.string().optional(),
  action: z.string().optional(),
  query: z.string().optional(),
  workstreamId: z.string().optional(),
  payload: z.record(z.string(), z.unknown()).default({})
})

export function createWorkstreamsData(environment: StoryEnvironment, scenario: Scenario) {
  const { content, data, connection } = environment
  const readOnly = scenario === 'read-only'
  const available = ['stages', 'stage-busy', 'stage-failure', 'read-only'].includes(scenario)
  const empty = scenario === 'empty' || data === 'empty'
  const name =
    content === 'unicode'
      ? '年末リリースの準備'
      : content === 'longNames'
        ? 'Release readiness for the cross-project Atlas workspace migration'
        : 'Release readiness'
  let decisionState: 'waiting-on-you' | 'settled' = 'waiting-on-you'
  let stageFailed = false
  let advanced = false
  let stopped = false
  let applied = available
  let resourceReads = 0
  let sequence = 0
  const todos = [
    {
      id: 'check-migrations',
      state: 'open',
      text: 'Check migration rollback',
      updatedAt: checkedAt
    }
  ]
  const rules = [{ text: 'Keep the previous deployment available for rollback.' }]
  const resource: {
    id: string
    revision: number
    basis: 'linked' | 'observed' | 'verified'
    purpose: string
    note: string | null
    subject: { kind: 'resource'; sourceKind: string; id: string; name: string }
  } = {
    id: 'rollout-checklist',
    revision: 1,
    basis: 'linked',
    purpose: 'Release checklist',
    note: null,
    subject: {
      kind: 'resource',
      sourceKind: 'project-path',
      id: 'checklist',
      name: 'Rollout checklist'
    }
  }
  const candidate: typeof resource.subject = {
    kind: 'resource',
    sourceKind: 'project-path',
    id: 'runbook',
    name: 'Rollback runbook'
  }
  const linksByWorkstream = new Map<string, (typeof resource)[]>()
  if (['resources', 'resource-retry', 'resource-target'].includes(scenario)) {
    linksByWorkstream.set(workstreamId, [
      resource,
      {
        ...resource,
        id: 'staging-log',
        basis: 'observed',
        purpose: 'Staging deployment log',
        subject: { ...resource.subject, id: 'staging-log', name: 'Staging deployment log' }
      },
      {
        ...resource,
        id: 'rollback-evidence',
        basis: 'verified',
        purpose: 'Evidence of a successful rollback test',
        subject: { ...resource.subject, id: 'rollback-evidence', name: 'Rollback test results' }
      }
    ])
  }
  const decisions = () => [
    {
      id: decisionId,
      state: decisionState,
      question: 'Approve the staged rollout for Atlas?',
      approvalId: 'atlas-release-approval',
      requestedAt: checkedAt,
      options: [{ id: 'yes', label: 'Approve staged rollout' }],
      ...(decisionState === 'settled' && { answerOptionId: 'yes', answeredBy: 'owner' })
    }
  ]
  const primary = (): Workstream => ({
    id: workstreamId,
    name,
    status: 'active',
    lifecycleEpoch: 1,
    revision: 4,
    goal: 'Verify the Atlas release and stage the rollout.',
    ownerHostId: 'local',
    orchestratorSessionId: coordinator.sessionId,
    liaisonSessionId: null,
    tracker: { id: 'ATL-42', namespace: 'linear:atlas' },
    summary: {
      stand: 'Migration verified in staging.',
      next: 'Confirm rollout.',
      updatedAt: checkedAt
    },
    members: [member],
    sessions:
      scenario === 'sessions'
        ? [
            coordinator,
            reviewer,
            { role: 'liaison', agent: 'Claude', sessionId: 'atlas-liaison', stoppedAt: checkedAt }
          ]
        : [coordinator, reviewer],
    todos,
    rules,
    decisions: decisions()
  })
  const backlog = (id: string, label: string): Workstream => ({
    id,
    name: label,
    status: 'stopped',
    lifecycleEpoch: 1,
    revision: 1,
    goal: 'Coordinate the remaining project work.',
    stopReason: 'The coordinator ended its session.',
    orchestratorSessionId: null,
    sessions: [],
    members: [],
    todos: [],
    rules: [],
    decisions: []
  })
  const archived: Workstream[] = [
    {
      ...backlog('search-index', 'Search index migration'),
      status: 'archived',
      activity: [{ summary: 'Index rebuilt and verified.', payload: { completion: true } }]
    },
    { ...backlog('accessibility', 'Accessibility audit'), status: 'archived' }
  ]
  const other = backlog('docs', 'Documentation refresh')
  const active = empty
    ? []
    : ['approval', 'detail', 'resource-target'].includes(scenario)
      ? [other, primary()]
      : [primary(), other]
  if (!empty && data === 'overloaded') {
    for (let index = 1; index <= 14; index++) {
      active.push(backlog(`follow-up-${index}`, `Release follow-up ${index}`))
    }
  }
  const pipeline = () => ({
    available,
    run: !applied
      ? null
      : {
          runId: 'atlas-release-run',
          pipelineId: definition.id,
          pipelineName: definition.name,
          status: stopped ? 'stopped' : advanced ? 'completed' : 'running',
          currentStageId: stopped || advanced ? null : 'review',
          revision: advanced || stopped ? 2 : 1,
          stages: [
            {
              ...definition.stages[0],
              gate: 'automatic',
              status: 'passed',
              round: 1,
              attempts: 1,
              handoffNote: 'Staging migrations are complete.',
              outputs: { migration: 'verified' }
            },
            {
              ...definition.stages[1],
              gate: 'approval',
              status: advanced ? 'passed' : stopped ? 'stopped' : 'waiting-on-you',
              round: 1,
              attempts: 1,
              interactive: !stopped && !advanced,
              checks: ['Rollback tested'],
              pendingDecisions: advanced || stopped ? [] : ['Confirm rollout'],
              sessions:
                stopped || advanced
                  ? []
                  : [{ role: 'work', sessionId: reviewer.sessionId, endedAt: null }]
            }
          ]
        }
  })
  const progress = () => ({
    checkedAt,
    agentsIdle: false,
    currentStep: 'review-open',
    completion: null,
    members: [
      {
        memberKey: member.memberKey,
        workspace: 'git',
        branch: member.branch,
        review: { state: 'open', identity: { provider: 'github', number: 42, repo: 'atlas/web' } }
      }
    ],
    sessions: [
      { sessionId: coordinator.sessionId, state: 'active', waitingReason: null },
      {
        sessionId: reviewer.sessionId,
        state: 'waiting',
        waitingReason: 'Awaiting rollout approval'
      }
    ]
  })
  const canControl = !readOnly

  async function invoke(id: string, args: unknown): Promise<unknown> {
    if (id === 'panel.projects') {
      if (scenario === 'loading') {
        return new Promise(() => {})
      }
      return {
        projects: scenario === 'no-grant' ? [] : [{ key: projectKey, label: 'Atlas workspace' }]
      }
    }
    const { view, action, query, workstreamId: selected, payload } = input.parse(args)
    if (id === 'panel.read') {
      switch (view) {
        case 'detail': {
          const ws = active.find((row) => row.id === selected)
          if (scenario === 'progress-unavailable' || connection === 'offline' || data === 'error') {
            return { workstream: ws, progress: null, canControl }
          }
          return {
            workstream: ws,
            progress: selected === workstreamId ? progress() : null,
            canControl,
            pipeline: selected === workstreamId ? pipeline() : { available, run: null }
          }
        }
        case 'resources': {
          if (scenario === 'resource-retry' && resourceReads++ === 0) {
            return { ok: false, code: 'unreachable' }
          }
          const items = selected ? (linksByWorkstream.get(selected) ?? []) : []
          return {
            ok: true,
            value: { items, total: items.length, nextCursor: null },
            canEdit: canControl,
            canLink: canControl && active.some((row) => row.id === selected)
          }
        }
        case 'resource-candidates': {
          const items = candidate.name.toLowerCase().includes(query?.toLowerCase() ?? '')
            ? [candidate]
            : []
          return { ok: true, value: { items, total: items.length } }
        }
        default:
          return {
            active,
            archived: empty
              ? []
              : archived.filter((row) =>
                  row.name.toLowerCase().includes(query?.toLowerCase() ?? '')
                ),
            canControl,
            pipelinesAvailable: available,
            pipelineCatalog: { available, definitions: available ? [definition] : [] }
          }
      }
    }
    if (id !== 'panel.action') {
      return { ok: false, reason: 'Unknown preview command.' }
    }
    const row = active.find((record) => record.id === payload.workstreamId)
    switch (action) {
      case 'decision.answer':
        if (scenario === 'approval-refused') {
          return { ok: false, reason: 'The owner approval is no longer open.' }
        }
        decisionState = 'settled'
        if (row) {
          row.decisions = decisions()
        }
        return { ok: true }
      case 'pipeline.control':
        if (scenario === 'stage-busy') {
          return new Promise(() => {})
        }
        if (scenario === 'stage-failure' && !stageFailed) {
          stageFailed = true
          return { ok: false, message: 'The pipeline changed. Review this stage and try again.' }
        }
        if (payload.controlAction === 'advance') {
          advanced = true
        } else if (payload.controlAction === 'stop') {
          stopped = true
        } else {
          applied = true
          advanced = false
          stopped = false
        }
        return { ok: true }
      case 'todo.add':
        row?.todos.push({
          id: `todo-${++sequence}`,
          state: 'open',
          text: String(payload.text),
          updatedAt: checkedAt + 1
        })
        return { ok: true }
      case 'todo.update': {
        const todo = row?.todos.find((entry) => entry.id === payload.todoId)
        if (todo) {
          todo.state = String(payload.state)
        }
        return { ok: true }
      }
      case 'rule.add':
        row?.rules.push({ text: String(payload.text) })
        return { ok: true }
      case 'liaison.toggle':
        if (row) {
          row.liaisonSessionId = payload.enabled === true ? 'atlas-liaison' : null
        }
        return { ok: true }
      case 'resource.link': {
        if (!row) {
          return { ok: false, code: 'target_missing' }
        }
        const items = linksByWorkstream.get(row.id) ?? []
        if (items.some((item) => item.subject.id === candidate.id)) {
          return { ok: true, value: { status: 'exists' } }
        }
        linksByWorkstream.set(row.id, [
          ...items,
          {
            ...resource,
            id: 'linked-runbook',
            subject: candidate,
            purpose: String(payload.purpose),
            note: typeof payload.note === 'string' ? payload.note : null
          }
        ])
        return { ok: true, value: { status: 'linked' } }
      }
      case 'resource.unlink': {
        const id = String(payload.workstreamId)
        const items = linksByWorkstream.get(id) ?? []
        linksByWorkstream.set(
          id,
          items.filter((link) => link.id !== payload.id)
        )
        return { ok: true, value: { status: 'removed' } }
      }
      case 'close.preview':
        return {
          ok: true,
          preview: {
            previewId: 'close-release',
            members: [
              {
                ...member,
                kind: 'worktree',
                safetyReason: 'Keep checkout: review is still open.',
                preselectedRemove: false
              }
            ]
          }
        }
      case 'close.commit': {
        const index = active.findIndex((row) => row.id === payload.workstreamId)
        if (index === -1) {
          return { ok: false, reason: 'Workstream not found.' }
        }
        const [row] = active.splice(index, 1)
        archived.unshift({ ...row, status: 'archived' })
        return { ok: true }
      }
      case 'workstream.reopen': {
        const index = archived.findIndex((row) => row.id === payload.workstreamId)
        if (index === -1) {
          return { ok: false, reason: 'Workstream not found.' }
        }
        const [row] = archived.splice(index, 1)
        active.unshift({ ...row, status: 'stopped', lifecycleEpoch: row.lifecycleEpoch + 1 })
        return { ok: true }
      }
      case 'workstream.create': {
        const workstream = {
          ...backlog(`new-${++sequence}`, String(payload.name)),
          goal: String(payload.goal ?? '')
        }
        active.unshift(workstream)
        return { status: 'created', workstream }
      }
      case 'workstream.restart':
        return { ok: false, reason: 'This preview has no agent host.' }
      default:
        return { ok: false, reason: 'This action is unavailable in the preview.' }
    }
  }
  return { invoke, initiallySelected: scenario === 'detail' ? workstreamId : null }
}
