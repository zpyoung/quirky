import type { ChatHandler } from './chat.js'
import type { CapturesContext } from './captures.js'
import type { CheckExpectation, CheckResult } from './check-results.js'
import type { FileReferencesContext } from './file-references.js'
import type {
  ExecutionLeasesContext,
  LanguageNavigationContext,
  OwnerApprovalsContext,
  SessionChildrenContext,
  SourceSnapshotsContext
} from './host-contracts.js'
import type { LiveResourcesContext } from './live-resources.js'
import type { LoopHistoryContext } from './loop-history.js'
import type { WorkspacesContext } from './workspaces.js'
import type { ProjectActivityContext } from './project-activity.js'
import type { ResourceCatalogContext } from './resource-catalog.js'
import type { ResourceViewsContext } from './resource-views.js'
import type { ReviewNotesContext } from './review-notes.js'
import type { ApprovedRequirementsContext } from './approved-requirements.js'
import type { WorkEvidenceContext } from './work-evidence.js'
import type { SessionsContext } from './sessions.js'
import type { WorkspaceTabsContext } from './workspace-tabs.js'
export type * from './captures.js'
export type * from './project-activity.js'
export type * from './chat.js'
export type * from './file-references.js'
export type * from './host-contracts.js'
export type * from './live-resources.js'
export type * from './session-chats.js'
export type * from './loop-history.js'
export type * from './workspaces.js'
export type * from './resource-catalog.js'
export type * from './resource-views.js'
export type * from './review-notes.js'
export type * from './approved-requirements.js'
export type * from './work-evidence.js'
export type * from './sessions.js'
export type * from './workspace-tabs.js'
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
export type JobOccurrenceKey = {
  projectKey: string
  operationId: string
  occurrence: string
  attempt: number
}
export type JobSignalType = { name: string; version: number }
export type JobWake =
  | {
      kind: 'signal'
      key: JobOccurrenceKey
      signal: JobSignalType
      payload: Record<string, unknown>
      receivedAt: number
    }
  | { kind: 'timeout'; key: JobOccurrenceKey; deadline: number }
/** What a job's command receives. */
export type JobClaim = { job: Job; lease: Lease; wake?: JobWake }
/** The payload of a `checks.result` wake. Assess `result` against `expected` with check-results. */
export type CheckWakePayload = {
  task: CheckTask
  run: {
    provider: 'github-actions' | 'gitlab-ci'
    repository: string
    id: string
    attempt: number
  }
  expected: CheckExpectation
  result: CheckResult
}
/** A later generation takes the task over and cancels what earlier ones were waiting for. */
export type CheckTask = { id: string; generation: number }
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
  worktrees: {
    id: string
    repoId: string
    projectId: string | null
    /** Only for a provider of `agentManifest` version 1 to `quirky.host`, when the host can tell. */
    branch?: string | null
  }[]
  detached: string[]
  /**
   * How often the owner took each approved project back from this plugin, with
   * `sessions.reviewedStart@1`. Another number than before means the approval is a new one.
   */
  withdrawals?: Record<string, number>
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
  /** A signed-in person's open panel sent this. Only for a project panel command with panels.session@1. */
  panel?: true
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
  | { kind: 'default-base' }
)
export type RepositoryResult =
  | {
      state: 'open' | 'closed' | 'merged' | 'draft'
      identity: ReviewIdentity
      headSha: string | null
    }
  | { state: 'head'; head: string }
  | { state: 'base'; baseRef: string }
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
  /** Hex SHA-256 of `JSON.stringify([projectKey, sessionId])`, given the ID `sessions@1` returned. */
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
export type Context = {
  workspaces: WorkspacesContext
  sessions: SessionsContext
  sessionChildren: SessionChildrenContext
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
  sourceSnapshots: SourceSnapshotsContext
  liveResources: LiveResourcesContext
  resourceCatalog: ResourceCatalogContext
  resourceViews: ResourceViewsContext
  fileReferences: FileReferencesContext
  captures: CapturesContext
  projectActivity: ProjectActivityContext
  languageNavigation: LanguageNavigationContext
  reviewNotes: ReviewNotesContext
  approvedRequirements: ApprovedRequirementsContext
  workEvidence: WorkEvidenceContext
  workspaceTabs: WorkspaceTabsContext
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
  loopHistory: LoopHistoryContext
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
    /** Needs jobs.waits@1. Saves the checkpoint and releases the lease. */
    wait(input: {
      lease: Lease
      checkpoint: unknown
      wait: JobOccurrenceKey & { signal: JobSignalType; deadline?: number }
    }): Promise<{ job: Job; state: 'waiting' | 'woken' }>
    /** Needs jobs.waits@1. */
    signal(
      input: JobOccurrenceKey & {
        signal: JobSignalType
        payload: Record<string, unknown>
        expiresAt?: number
      }
    ): Promise<{ state: 'stored' | 'woken' | 'closed' }>
  }
  /** Needs checks@1. */
  checks: {
    /** Parks the job until a CI check that already exists finishes. Starts nothing. */
    wait(input: {
      lease: Lease
      checkpoint: unknown
      wait: JobOccurrenceKey
      task: CheckTask
      workspaceId: string
      check: string
      revision: string
      runId?: string
      budget: { expiresAt: number; reads: number }
    }): Promise<
      | { state: 'waiting' | 'woken'; job: Job; expected: CheckExpectation }
      | { state: 'unsupported'; reason: string }
    >
    control(input: {
      projectKey: string
      task: CheckTask
      state: 'active' | 'paused' | 'over_budget' | 'stopped'
    }): Promise<{ state: 'active' | 'paused' | 'over_budget' | 'stopped'; cancelled: number }>
    status(input: JobOccurrenceKey): Promise<{
      state: 'following' | 'evidence' | 'delivered' | 'closed'
      reason: string | null
      task: CheckTask
      readsLeft: number
      expected: CheckExpectation
      result: CheckResult | null
    } | null>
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
  /** Sealed by the host's secret store. Requires secrets@1; `set` fails where nothing can seal it. */
  secrets: {
    set(key: string, value: string): Promise<{ ok: true }>
    get(key: string): Promise<{ value: string | null }>
    delete(key: string): Promise<{ ok: true }>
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
        jobs: Pick<Context['jobs'], 'enqueue' | 'signal'>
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
