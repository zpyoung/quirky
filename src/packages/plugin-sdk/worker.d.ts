import type { ChatHandler } from './chat.js'
import type {
  ExecutionLeasesContext,
  OwnerApprovalsContext,
  SessionsContext,
  WorkspacesContext
} from './host-contracts.js'
export type * from './chat.js'
export type * from './host-contracts.js'
export type Lease = { jobId: string; token: string }
export type Job = {
  jobId: string
  handler: string
  version: number
  status: 'running' | 'queued' | 'done' | 'paused' | 'cancelled'
  checkpoint: unknown
  dueAt: number
  attempts: number
}
export type Stored = {
  collection: string
  id: string
  value: unknown
  revision: number
  schema: number
}
export type Completion = {
  eventId: string
  cursor: string
  session: string
  completedAt: number
  projectId: string
}
export type Session = {
  session: string
  state: 'running' | 'completed' | 'unavailable'
  summary?: string
}
type Page<T> = { items: T[]; cursor: string | null }
type Query = { cursor?: string; limit?: number }
type Operation = { operationId: string; lease: Lease }
/** Desktop sidebar resources returned by the slot's projects-scoped panel command. */
export type SidebarItem = {
  projectKey: string
  resourceId: string
  title: string
  description?: string
  badge?: string
  hostId?: string
  workspaceKey?: `folder:${string}` | `worktree:${string}`
  homePath?: string
}
export type ProjectCatalog = {
  approved: string[]
  projects: { id: string; displayName: string; sourceRepoIds: string[] }[]
  repos: { id: string; projectGroupId: string | null }[]
  groups: { id: string; name: string; parentGroupId: string | null }[]
  folders: { id: string; name: string; projectGroupId: string | null }[]
  worktrees: { id: string; repoId: string; projectId: string | null }[]
  detached: string[]
}
export type ToolSource = {
  agent: string
  session: string
  workspace: string
  branch?: string
  commit?: string
}
export type ConsultExport = {
  version: 1
  projectKey: string
  title: string
  context: string
  summary: string
  openPoints: string
}
export type ConsultReceipt = { reference: string }
export type Invocation = {
  /** Only a project panel on the authenticated mobile transport with panels.mobile@1. */
  clientKind?: 'mobile'
  /** Only a verified local tool call with toolSource@1 can carry this project-bound identity. */
  source?: ToolSource
  kind: 'desktop' | 'local-cli' | 'paired-device' | 'avatar' | 'bot' | 'plugin' | 'job' | 'consult'
  subject: string
  authority?: string
  projectKeys: string[]
  readProjectKeys?: string[]
}
export type ReviewIdentity = { provider: 'github' | 'gitlab'; repo: string; number: number }
export type RepositoryQuery = {
  projectKey: string
  repoId: string
  scope?: Omit<ExecutionSnapshotStateQuery, 'projectKey'>
} & (
  | { kind: 'review'; branch: string; headCommit: string | null; known?: ReviewIdentity | null }
  | { kind: 'head'; branch: string }
  | { kind: 'contains'; commit: string; baseRef: string }
)
export type RepositoryResult =
  | {
      state: 'open' | 'closed' | 'merged' | 'draft'
      identity: ReviewIdentity
      headSha: string | null
    }
  | { state: 'head'; head: string }
  | { state: 'missing' | 'none' | 'yes' | 'no' | 'unknown' }
export type BotItemStatus = {
  itemId: string
  botId: string
  number: number
  attempt: number
  delivered: boolean
  status: 'working' | 'canceled' | 'done' | 'capped'
}
export type BotItemAction = { projectKey: string; lease: Lease } & (
  | { action: 'find'; key: string }
  | { action: 'status' | 'resume'; itemId: string }
  | {
      action: 'send'
      key: string
      attempt: number
      botId: string
      title: string
      text: string
      lineage: { runId: string; stepId: string; depth: number }
    }
)
export type ExecutionSnapshotOverlay = { relativePath: string; content: string }
export type ExecutionSnapshotStateQuery = {
  projectKey: string
  workspaceId: string
  hostId?: string
  scope?: { scopeId: string; leaseId: string; token: string; runId: string }
}
export type ExecutionSnapshotStateResult =
  | {
      state: 'git'
      headOid: string | null
      dirty: boolean
      dirtyPaths: string[]
      branch: string | null
      activeSessions: number
    }
  | { state: 'folder'; activeSessions: number }
  | {
      state: 'unavailable'
      reason: 'not_found' | 'peer_offline' | 'peer_unsupported' | 'git_unreadable' | 'scope_denied'
    }
export type ExecutionSnapshotRunRequest = {
  operationId: string
  projectKey: string
  workspaceId: string
  hostId?: string
  scope?: ExecutionSnapshotStateQuery['scope']
  baseRef?: string
  overlays?: ExecutionSnapshotOverlay[]
  command: string
  cwdRelative?: string
  env?: Record<string, string>
  timeoutSeconds?: number
}
export type ExecutionSnapshotRunResult =
  | {
      status: 'completed'
      exitCode: number | null
      timedOut: boolean
      stdout: string
      stderr: string
      headBefore: string | null
      headAfter: string | null
      sourceChanged: boolean
      durationMs: number
    }
  | {
      status: 'unavailable'
      reason:
        | 'folder_workspace'
        | 'not_found'
        | 'peer_offline'
        | 'peer_unsupported'
        | 'git_unreadable'
        | 'snapshot_failed'
        | 'scope_denied'
        | 'cancelled'
    }
export type AgentUsageSample = {
  sampleId: string
  cursor: string
  sessionId: string
  projectKey: string
  workspaceId: string | null
  agent: string | null
  model: string | null
  revision: number
  capturedAt: number
  micros: string | null
  currency: string | null
  quality: 'reported' | 'estimated' | 'partial' | 'unavailable'
}
type LoopAttemptKey = { n: number; attempt: number }
/** An unknown cost is null with the quality `unavailable`, never zero. */
type LoopCost = { micros: number | null; quality: AgentUsageSample['quality'] }
/**
 * What one loop did. Experimental. Null means unknown, or that it doesn't apply; it is never zero.
 * Times are epoch milliseconds, and each list is oldest first.
 */
export type LoopRecord = {
  version: 1
  id: string
  /** Compare it only for equality. */
  revision: string
  purpose: 'live' | 'replay' | 'shadow'
  workspace: 'git' | 'folder'
  state: 'open' | 'ended'
  pauseReason: string | null
  /** Null while open. `stopped` is neither a success nor a failure, and nobody records who did it. */
  outcome: 'verified' | 'finished-unverified' | 'stopped' | null
  startedAt: number
  endedAt: number | null
  iterations: number
  objective: {
    class: 'standard' | 'complete' | 'improve' | 'maintain'
    revision: number | null
    /** Signals that must pass. An evaluator's or a rubric's pass is a model's judgment. */
    signals: { command: number; evaluator: number; rubric: number }
  }
  policy: {
    preset: 'until-done' | 'interval' | 'queue'
    sessionPolicy: 'fresh' | 'continue'
    pacing: 'on-idle' | 'interval'
    asksBeforeNext: boolean
    checkpointRecovery: 'ask' | 'automatic' | null
    limits: ('cost' | 'time' | 'iterations' | 'resets' | 'concurrency')[]
    edited: boolean
  }
  roles: {
    worker: { agent: string; model: string | null }
    judge: 'claude' | 'codex' | null
  }
  total: {
    cost: LoopCost
    /** What the owner entered for usage nobody measured. It isn't part of `cost`. */
    assumedMicros: number
    activeMs: number | null
    /** Pacing, limit resets and people together, so never human time. */
    waitingMs: number | null
  }
  interventions: {
    steerNotes: number
    limitsLoosened: { personClient: number; other: number } | null
  }
  attempts: (LoopAttemptKey & {
    objectiveRevision: number | null
    sessionPolicy: 'fresh' | 'continue' | null
    restored: boolean
    /** True is certain. An edit made while the app restarted is missed. */
    steered: boolean
    disposition:
      | 'advanced'
      | 'unchanged'
      | 'regressed'
      | 'unverified'
      | 'crashed'
      | 'stopped'
      | 'interrupted'
    startedAt: number
    endedAt: number
    activeMs: number | null
    waitingMs: number | null
    /** Can include an amount the owner entered, and is `partial` if it does. */
    cost: LoopCost
    changedPaths: number | null
    /** `unknown` also counts a metric that has no target to pass. */
    checks: { passed: number; failed: number; unknown: number; dropped: number }
  })[]
  decisions: {
    seq: number
    at: number
    attempt: LoopAttemptKey | null
    outcome:
      | 'observing'
      | 'iterating'
      | 'waiting'
      | 'item-succeeded'
      | 'succeeded'
      | 'capped'
      | 'best-effort'
      | 'paused'
      | 'stopped'
    reason: string | null
    progress: 'progress' | 'no-material-change' | 'regression' | 'unknown' | null
    unmet: { failed: number; unmeasured: number }
  }[]
  checkpoints: {
    seq: number
    at: number
    attempt: LoopAttemptKey | null
    objectiveRevision: number
    standing: 'better' | 'same' | 'worse' | 'unknown'
    eligible: boolean
    withdrawn: boolean
  }[]
  restores: {
    seq: number
    at: number
    checkpoint: number
    trigger: 'automatic' | 'user' | null
    state: 'applying' | 'applied' | 'rolled-back' | 'conflict' | null
  }[]
  ownerDecisions: {
    id: string
    kind: 'restore' | 'reset' | null
    state:
      | 'pending'
      | 'approved'
      | 'declined'
      | 'superseded'
      | 'applied'
      | 'failed'
      | 'unknown'
      | null
    askedAt: number
    waitedMs: number | null
  }[]
  /** What the lists above lack. `iterations` have no attempt record, as in a Standard loop. */
  omitted: {
    attempts: number
    decisions: number
    checkpoints: number
    restores: number
    ownerDecisions: number
    iterations: number
  }
}
export type Context = {
  workspaces: WorkspacesContext
  sessions: SessionsContext
  executionLeases: ExecutionLeasesContext
  ownerApprovals: OwnerApprovalsContext
  botItems: {
    list(input: { projectKey: string }): Promise<{ id: string; name: string }[]>
    execute(input: BotItemAction): Promise<BotItemStatus | null>
  }
  executionSnapshots: {
    supportsScopeReads?: true
    supportsScopeExecution?: true
    readState(input: ExecutionSnapshotStateQuery): Promise<ExecutionSnapshotStateResult>
    run(input: ExecutionSnapshotRunRequest): Promise<ExecutionSnapshotRunResult>
  }
  agentUsage: {
    changes(input: {
      projectKey: string
      cursor?: string
      limit?: number
    }): Promise<{ items: AgentUsageSample[]; cursor: string | null }>
    session(input: { projectKey: string; sessionId: string }): Promise<{
      sessionId: string
      samples: AgentUsageSample[]
      coverage: 'complete' | 'partial' | 'unavailable'
    }>
  }
  /** Experimental. */
  loopHistory: {
    list(input: {
      projectKey: string
      cursor?: string
      limit?: number
    }): Promise<{ items: { id: string; revision: string }[]; cursor: string | null }>
    read(input: { projectKey: string; id: string }): Promise<LoopRecord>
  }
  projectAlerts: {
    send(input: {
      operationId: string
      lease: Lease
      projectKey: string
      to: ('desktop' | 'mobile')[]
      title: string
      body: string
    }): Promise<{ delivered: boolean }>
  }
  repositoryReviews: { inspect(input: RepositoryQuery): Promise<RepositoryResult> }
  invocation?: Invocation
  projects: { catalog(): Promise<ProjectCatalog> }
  profile: { directory(): Promise<{ path: string; generation: string }> }
  records: {
    get(input: { collection: string; id: string }): Promise<Stored | null>
    list(input: Query & { collection: string }): Promise<Page<Stored>>
    commit(input: {
      writes: (Omit<Stored, 'revision'> & { expectedRevision: number })[]
      lease?: Lease
    }): Promise<{ revisions: number[] }>
  }
  jobs: {
    verify(input: { lease: Lease }): Promise<{ expiresAt: number }>
    enqueue(
      input: Pick<Job, 'handler' | 'version' | 'checkpoint' | 'dueAt'> & { operationId: string }
    ): Promise<Job>
    checkpoint(input: {
      lease: Lease
      checkpoint: unknown
      status: 'queued' | 'done' | 'paused'
      dueAt?: number
    }): Promise<Job>
    cancel(input: { jobId: string }): Promise<Job>
  }
  agents: {
    completed(input?: Query & { projectKey?: string }): Promise<Page<Completion>>
    inspect(input: { projectKey?: string; session: string }): Promise<Session>
    start(
      input: Operation & { projectKey?: string; source: string; prompt: string }
    ): Promise<Session>
    message(
      input: Operation & { projectKey?: string; session: string; prompt: string }
    ): Promise<Session>
  }
  availability: {
    check(input: {
      pluginKey: string
      projectKey: string
      name: string
      version: number
    }): Promise<{ available: true } | { available: false; reason: 'not_enabled' | 'incompatible' }>
  }
  requests: {
    verify(input: {
      consumer: string
      projectKey: string
      name: string
      version: number
      authority: string
    }): Promise<boolean>
    send(input: {
      pluginKey: string
      name: string
      version: number
      projectKey: string
      input: Record<string, unknown>
    }): Promise<
      | { available: false; reason: 'not_enabled' | 'incompatible' }
      | { available: true; result: Record<string, unknown> }
    >
  }
  plugins: {
    call(input: {
      pluginKey: string
      name: string
      version: number
      input: unknown
    }): Promise<unknown>
  }

  contracts: Readonly<Record<string, number>>
  storage: {
    set(key: string, value: unknown): Promise<{ ok: true }>
    get(key: string): Promise<{ value: unknown }>
    keys(): Promise<{ keys: string[] }>
  }
}
export type Command = (context: Context, input: unknown) => unknown
export type PullRequestObservation = {
  projectKey: string
  worktreeId: string
  body: string | null
  pr: {
    number: number
    title: string
    url: string
    headRefName?: string | null
    state: 'draft' | 'open' | 'closed' | 'merged'
    checksStatus: 'pending' | 'success' | 'failure' | 'neutral'
  }
}
export type Registry = {
  on(
    event: 'pullRequest.observed',
    handler: (
      ctx: Pick<Context, 'projects' | 'profile'>,
      event: PullRequestObservation
    ) => void | Promise<void>
  ): void
  workflow(id: string, handler: ChatHandler): void
  on(
    event: 'agent.session.completed',
    handler: (
      ctx: {
        records: Pick<Context['records'], 'get' | 'commit'>
        jobs: Pick<Context['jobs'], 'enqueue'>
        panels: { publish(topic: string, data: unknown): Promise<{ delivered: number }> }
      },
      event: Completion
    ) => void | Promise<void>
  ): void
  command(id: string, handler: Command): void
}
export type Plugin = {
  prepare(registry: Registry): void | Promise<void>
  dispose?(): void | Promise<void>
}
export declare function definePlugin(definition: Plugin): Plugin
