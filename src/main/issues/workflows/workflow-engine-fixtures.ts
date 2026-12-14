import type {
  WorkflowPipelineDefinition as PipelineDefinition,
  WorkflowPipelineLibraryEntry as PipelineLibraryEntry
} from '../../../shared/issues/workflows/workflow-pipeline-selection'
import type { IssueActor, IssueRecord } from '../../../shared/issues/issue-types'
import type {
  ContinuingWork,
  PinnedPlan,
  StepResource,
  WorkflowOrigin,
  WorkflowRunDetail,
  WorkflowRunSummary
} from '../../../shared/issues/workflows/workflow-run-types'
import type { WorkflowDefinition } from '../../../shared/issues/workflows/workflow-types'
import type { WorkflowValidationContext } from '../../../shared/issues/workflows/workflow-validation'
import { serializeWorkflow } from '../../../shared/issues/workflows/workflow-yaml'
import { IssueStore } from '../issue-store'
import { fixtureCatalog, HUMAN, QUIRKY_KEY, QUIRKY_TARGET } from '../issues-fixtures'
import { IssuesService } from '../issues-service'
import { readText } from '../issues-row-mapping'
import { liveWorkflows } from './workflow-definitions'
import { detectMatches, type DetectionDeps } from './workflow-detection'
import { errorText, type EngineContext } from './workflow-engine-context'
import { IssueWorkflowEngine } from './workflow-engine'
import { reservationOf } from './workflow-reservations'
import type {
  AttentionPort,
  FoundWork,
  LaunchIntent,
  LaunchResult,
  PlanningPort,
  ReviewProbe,
  ReviewProbeResult,
  StartWorkLauncher,
  WorkStatus,
  WorkflowRuntimePorts
} from './workflow-launch-ports'

export const START_TIME = 1_800_000_000_000
export const MINUTE = 60_000
export const DAY = 86_400_000

const BUG_FIX: PipelineDefinition = {
  id: 'bug-fix',
  name: 'bug-fix',
  description: '',
  defaultFor: ['bug'],
  stages: []
}

export function pipelineEntry(definition: PipelineDefinition = BUG_FIX): PipelineLibraryEntry {
  return {
    id: definition.id,
    filePath: `/pipelines/${definition.id}.yaml`,
    rawYaml: '',
    valid: true,
    definition,
    issues: [],
    updatedAt: '2026-12-11T00:00:00.000Z'
  }
}

const BASE_VALIDATION: WorkflowValidationContext = {
  isFolderProject: false,
  pipelines: [pipelineEntry()],
  repoIds: ['repo-quirky'],
  workstreams: [{ id: 'ws-tests' }],
  bots: [{ id: 'scout' }],
  botsAvailable: true
}

/** A claiming workflow that asks first and runs one bug-fix worktree run for high bugs. */
export function hotBugs(overrides: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return {
    id: 'hot-bugs',
    name: 'Hot bugs',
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
        done: 'end',
        failed: 'end'
      }
    },
    ...overrides
  }
}

export function bugFixAt(description: string): PipelineLibraryEntry {
  return pipelineEntry({ ...BUG_FIX, description })
}

export function agentOnBranch(branch: string, commit = 'c0ffee'): IssueActor {
  return {
    kind: 'agent',
    tool: 'claude',
    model: 'opus',
    session: { agentSessionId: 'session-1' },
    worktreeId: 'repo-quirky::/work/quirky',
    branch,
    commit
  }
}

type LaunchRecord = { resource: StepResource; attempt: number; status: WorkStatus }

/** An in-memory launcher that keeps one record per step key and ends work when a test says so. */
export class FakeLauncher implements StartWorkLauncher {
  readonly records = new Map<string, LaunchRecord>()
  readonly launched: string[] = []
  readonly plans: PinnedPlan[] = []
  throwOnLaunch: string | null = null
  throwAfterCreate: string | null = null
  refuseWith: string | null = null
  findUnknown: string | null = null
  private sequence = 0

  constructor(private readonly action: PinnedPlan['action']) {}

  async find(stepKey: string): Promise<FoundWork> {
    if (this.findUnknown) {
      return { state: 'unknown', reason: this.findUnknown }
    }
    const record = this.records.get(stepKey)
    if (!record) {
      return { state: 'none' }
    }
    return record.status.state === 'running'
      ? { state: 'live', resource: record.resource, attempt: record.attempt }
      : {
          state: 'ended',
          resource: record.resource,
          attempt: record.attempt,
          status: record.status
        }
  }

  async launch(
    plan: PinnedPlan,
    origin: WorkflowOrigin,
    _issue: IssueRecord,
    intent: LaunchIntent
  ): Promise<LaunchResult> {
    if (this.throwOnLaunch) {
      throw new Error(this.throwOnLaunch)
    }
    if (this.refuseWith) {
      return { status: 'refused', code: 'refused', reason: this.refuseWith }
    }
    const existing = this.records.get(origin.stepKey)
    if (existing && existing.attempt >= origin.attempt && existing.status.state === 'running') {
      return { status: 'started', resource: existing.resource }
    }
    this.sequence += 1
    const resource = this.makeResource(plan, intent)
    this.records.set(origin.stepKey, {
      resource,
      attempt: origin.attempt,
      status: { state: 'running', attention: null }
    })
    this.launched.push(origin.stepKey)
    this.plans.push(plan)
    if (this.throwAfterCreate) {
      throw new Error(this.throwAfterCreate)
    }
    return { status: 'started', resource }
  }

  async resume(resource: StepResource): Promise<LaunchResult> {
    return { status: 'started', resource }
  }

  async status(resource: StepResource): Promise<WorkStatus> {
    for (const record of this.records.values()) {
      if (JSON.stringify(record.resource) === JSON.stringify(resource)) {
        return record.status
      }
    }
    return { state: 'gone' }
  }

  describe(resource: StepResource): ContinuingWork {
    const id = resource.kind === 'bot-item' ? resource.itemId : resource.workstreamId
    return { label: resource.label, stop: { kind: 'one-off', id } }
  }

  /** Ends or changes the work a step key launched. */
  setStatus(stepKey: string, status: WorkStatus): void {
    const record = this.records.get(stepKey)
    if (!record) {
      throw new Error(`No work was launched for ${stepKey}`)
    }
    record.status = status
  }

  stepKeys(): string[] {
    return [...this.records.keys()]
  }

  private makeResource(plan: PinnedPlan, intent: LaunchIntent): StepResource {
    const id = `${this.action}-${this.sequence}`
    switch (this.action) {
      case 'worktree_run': {
        const worktreeId = `repo-quirky::/work/${intent.worktreeName ?? id}`
        return {
          kind: 'one-off',
          workstreamId: id,
          worktreeId,
          workspaceKey: `worktree:${worktreeId}`,
          label: intent.title
        }
      }
      case 'new_workstream':
        return { kind: 'workstream', workstreamId: id, label: intent.title }
      case 'feed_workstream':
        return {
          kind: 'todo',
          workstreamId: plan.workstreamId ?? 'ws-tests',
          todoId: id,
          label: intent.title
        }
      case 'hand_to_bot':
        return { kind: 'bot-item', botId: plan.botId ?? 'scout', itemId: id, label: intent.title }
    }
  }
}

export class FakeReview implements ReviewProbe {
  byBranchResult: ReviewProbeResult = { state: 'none' }
  readonly byUrlResults = new Map<string, ReviewProbeResult>()
  head: { head: string } | 'missing' | 'unknown' = { head: 'c0ffee' }
  contained: 'yes' | 'no' | 'unknown' = 'no'
  readonly byBranchCalls: Parameters<ReviewProbe['byBranch']>[0][] = []
  readonly byUrlCalls: string[] = []

  async byBranch(input: Parameters<ReviewProbe['byBranch']>[0]): Promise<ReviewProbeResult> {
    this.byBranchCalls.push(input)
    const result = this.byBranchResult
    const otherReview =
      input.known &&
      (result.state === 'open' ||
        result.state === 'draft' ||
        result.state === 'merged' ||
        result.state === 'closed') &&
      result.identity.number !== input.known.number
    return otherReview ? { state: 'none' } : result
  }

  async byUrl(prUrl: string): Promise<ReviewProbeResult> {
    this.byUrlCalls.push(prUrl)
    return this.byUrlResults.get(prUrl) ?? { state: 'none' }
  }

  async containedInBase(): Promise<'yes' | 'no' | 'unknown'> {
    return this.contained
  }

  async branchHead(): Promise<{ head: string } | 'missing' | 'unknown'> {
    return this.head
  }
}

export class FakeAttention implements AttentionPort {
  readonly requests: Parameters<AttentionPort['request']>[0][] = []
  readonly resolved: { subject: Parameters<AttentionPort['resolve']>[0]; outcome: string }[] = []
  readonly notifications: Parameters<AttentionPort['notify']>[0][] = []

  request(input: Parameters<AttentionPort['request']>[0]): void {
    this.requests.push(input)
  }

  resolve(subject: Parameters<AttentionPort['resolve']>[0], outcome: string): void {
    this.resolved.push({ subject, outcome })
  }

  notify(input: Parameters<AttentionPort['notify']>[0]): void {
    this.notifications.push(input)
  }
}

export function workflowHarness(options: { bind?: boolean } = {}) {
  let clock = START_TIME
  const store = new IssueStore({ profileDirectory: ':memory:' })
  const service = new IssuesService({
    db: store,
    catalog: () => fixtureCatalog(),
    now: () => clock
  })
  const logs: string[] = []
  const validation: WorkflowValidationContext = { ...BASE_VALIDATION }
  const engine = new IssueWorkflowEngine({
    store,
    service,
    now: () => clock,
    log: (message, error) =>
      logs.push(error === undefined ? message : `${message}: ${errorText(error)}`),
    validationContext: () => validation
  })
  const launchers = {
    worktreeRun: new FakeLauncher('worktree_run'),
    newWorkstream: new FakeLauncher('new_workstream'),
    feedWorkstream: new FakeLauncher('feed_workstream'),
    handToBot: new FakeLauncher('hand_to_bot')
  }
  const review = new FakeReview()
  const attention = new FakeAttention()
  const library: PipelineLibraryEntry[] = [pipelineEntry()]
  const pipelineListeners = new Set<() => void>()
  const planning: PlanningPort = {
    repoLabel: async (repoId) => (repoId === 'repo-quirky' ? 'quirky' : null),
    baseRefFor: async () => 'main',
    defaultOrchestrator: () => ({ agent: 'claude', model: 'opus' }),
    workstream: async (id) =>
      id === 'ws-tests' ? { id, name: 'Test gaps', archived: false } : null,
    bot: async (id) => (id === 'scout' ? { id, name: 'Scout' } : null),
    branchPrefix: () => 'zpyoung'
  }
  const ports: WorkflowRuntimePorts = {
    ...launchers,
    review,
    attention,
    planning,
    lineageForActor: async () => null,
    pipelines: {
      get: async (id) => {
        const entry = library.find((candidate) => candidate.id === id)
        if (!entry) {
          throw new Error(`No pipeline ${id}`)
        }
        return entry
      },
      list: async () => [...library],
      onChanged: (listener) => {
        pipelineListeners.add(listener)
        return () => {
          pipelineListeners.delete(listener)
        }
      }
    }
  }
  if (options.bind ?? true) {
    engine.bindPorts(ports)
  }
  const ctx: EngineContext = {
    store,
    service,
    now: () => clock,
    ports: () => ports,
    log: (message) => logs.push(message),
    probedAt: new Map()
  }
  const detectionDeps: DetectionDeps = {
    liveWorkflows: (projectKey) => liveWorkflows(store.connection(), projectKey),
    reservationOf
  }

  const harness = {
    ctx,
    ports,
    validation,
    store,
    service,
    engine,
    launchers,
    review,
    attention,
    library,
    logs,
    advance: (ms: number): void => {
      clock += ms
    },
    now: (): number => clock,

    /** Creates a workflow from a definition, and turns it on as a person unless told otherwise. */
    saveWorkflow(
      definition: WorkflowDefinition,
      options: { enable?: boolean; byUser?: boolean; projectKey?: string } = {}
    ): string {
      const byUser = options.byUser ?? true
      const saved = engine.revisions.saveWorkflow(
        {
          projectKey: options.projectKey ?? QUIRKY_KEY,
          slug: definition.id,
          yaml: serializeWorkflow(definition),
          source: 'editor',
          byUser
        },
        HUMAN
      )
      if (options.enable ?? true) {
        engine.revisions.setEnabled(
          { workflowUid: saved.workflow.uid, enabled: true, byUser: true },
          HUMAN
        )
      }
      return saved.workflow.uid
    },

    async fileIssue(
      title: string,
      extra: {
        kind?: 'bug' | 'task' | 'test_gap' | 'idea'
        priority?: 'urgent' | 'high' | 'medium' | 'low' | 'none'
        labels?: string[]
        location?: string
        actor?: IssueActor
        status?: 'backlog' | 'todo'
        target?: { workspace: string }
      } = {}
    ): Promise<IssueRecord> {
      const result = await service.create(
        {
          target: extra.target ?? QUIRKY_TARGET,
          kind: extra.kind ?? 'bug',
          title,
          priority: extra.priority ?? 'medium',
          notDuplicate: true,
          ...(extra.status ? { status: extra.status } : {}),
          ...(extra.labels ? { labels: extra.labels } : {}),
          ...(extra.location ? { location: extra.location } : {})
        },
        extra.actor ?? HUMAN
      )
      if (result.kind !== 'created') {
        throw new Error('expected the issue to be created')
      }
      return result.issue
    },

    async raise(issueId: string, priority: 'urgent' | 'high' | 'medium' | 'low'): Promise<void> {
      await service.update({ id: issueId, priority }, HUMAN)
    },

    /** Lets the pump finish everything the last write set moving. */
    async settle(): Promise<void> {
      await engine.settle()
    },

    allRuns(): WorkflowRunSummary[] {
      return engine.listRuns({ projectKeys: [QUIRKY_KEY] })
    },

    runOf(issueId: string): WorkflowRunSummary {
      const run = harness.allRuns().find((candidate) => candidate.issueId === issueId)
      if (!run) {
        throw new Error(`no run for ${issueId}`)
      }
      return run
    },

    /** Ends the work a step launched, as its launcher would report it, and lets the engine notice. */
    endWork(
      runId: string,
      status: WorkStatus,
      options: { stepId?: string; launcher?: keyof typeof launchers } = {}
    ): void {
      launchers[options.launcher ?? 'worktreeRun'].setStatus(
        `${runId}/${options.stepId ?? 'fix'}`,
        status
      )
      engine.noteWorkChanged()
    },

    onlyRun(): WorkflowRunSummary {
      const runs = harness.allRuns()
      if (runs.length !== 1) {
        throw new Error(`expected one run, found ${runs.length}`)
      }
      return runs[0]
    },

    detail(runId: string): WorkflowRunDetail {
      return engine.getRun(runId)
    },

    /** Approves the open offer of a run as a person. */
    async approve(runId: string): Promise<WorkflowRunDetail> {
      const offer = engine.runSummary(runId).offer
      if (!offer) {
        throw new Error('the run has no open offer')
      }
      const approved = await engine.approve({ offerId: offer.id }, HUMAN)
      await engine.settle()
      return approved
    },

    events(): { kind: string; summary: string; runId: string | null }[] {
      return store
        .connection()
        .prepare('SELECT kind, summary, run_id FROM workflow_events ORDER BY id')
        .all()
        .map((row) => ({
          kind: readText(row, 'kind'),
          summary: readText(row, 'summary'),
          runId: typeof row.run_id === 'string' ? row.run_id : null
        }))
    },

    /** Makes detection throw, so every issue change is logged for replay instead. */
    breakDetection(): void {
      store.setAfterWrite(() => {
        throw new Error('detection is down')
      })
    },

    restoreDetection(): void {
      store.setAfterWrite((scope, changes) => detectMatches(scope, changes, detectionDeps))
    },

    changePipeline(entry: PipelineLibraryEntry): void {
      const index = library.findIndex((candidate) => candidate.id === entry.id)
      if (index === -1) {
        library.push(entry)
      } else {
        library[index] = entry
      }
      for (const listener of pipelineListeners) {
        listener()
      }
    }
  }
  return harness
}

export type WorkflowHarness = ReturnType<typeof workflowHarness>
