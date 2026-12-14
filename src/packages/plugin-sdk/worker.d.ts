import type { ChatHandler } from './chat.js'
export type * from './chat.js'
export type RunCost = {
  currency: string | null
  micros: string | null
  quality: 'reported' | 'estimated' | 'partial' | 'unavailable'
}
export type RunSummary = {
  definition?: { kind: 'snapshot' | 'revision'; id: string }
  revision?: number
  finishedAt?: string | null
  archivedAt?: string | null
  coverage?: 'complete' | 'partial'
  cost?: RunCost
  runId: string
  workstreamId: string
  status: 'running' | 'completed' | 'stopped'
  startedAt: string
  updatedAt: string
}
export type Stage = {
  cost?: RunCost
  openedAt?: string | null
  finishedAt?: string | null
  sessions?: {
    attempt: number | null
    sessionId: string
    memberId: string | null
    role: 'work' | 'fix' | 'check'
    round: number | null
    agent: string
    model: string | null
    startedAt: string
    endedAt: string | null
    outcome: string
    cost: RunCost
  }[]
  checks?: {
    memberId: string
    outcome: string
    attempt: number
    round: number
    at: string
    diagnostic: string
  }[]
  decisions?: {
    id: string
    state: string
    kind: string
    by: string | null
    at: string
    round: number | null
    optionId: string | null
  }[]
  stageId: string
  status: string
  attempts: number
  round: number
  gates: string[]
  moreGates: boolean
}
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
export type Proposal = {
  actor: 'desktop-owner'
  contract: 'issues.create@1'
  pluginKey: string
  projectId: string
  codeRevision: string
  workspace: string
  projectKeys: string[]
  baseRevision: number
  expiresAt: number
  operationId: string
  digest: string
  draft: { title: string; description: string }
  status: 'pending' | 'applied' | 'refused' | 'uncertain'
  reference: string | null
}
type Page<T> = { items: T[]; cursor: string | null }
type Query = { cursor?: string; limit?: number }
type Operation = { operationId: string; lease: Lease }
export type ProjectCatalog = {
  approved: string[]
  projects: { id: string; displayName: string; sourceRepoIds: string[] }[]
  repos: { id: string; projectGroupId: string | null }[]
  groups: { id: string; name: string; parentGroupId: string | null }[]
  folders: { id: string; name: string; projectGroupId: string | null }[]
  worktrees: { id: string; repoId: string; projectId: string | null }[]
  detached: string[]
}
export type Invocation = {
  kind: 'desktop' | 'local-cli' | 'paired-device' | 'avatar' | 'plugin' | 'job'
  subject: string
  authority?: string
  projectKeys: string[]
}
export type Context = {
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
  issues: {
    list(input?: { limit?: number }): Promise<{ id: string; title: string }[]>
    proposeChange(input: Operation & { draft: Proposal['draft'] }): Promise<Proposal>
    proposal(input: { operationId: string }): Promise<Proposal | null>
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
  pipelines: {
    runs: {
      list(input?: { status?: RunSummary['status']; limit?: number; cursor?: string }): Promise<{
        runs: RunSummary[]
        cursor: string | null
        coverage: 'current' | 'history' | 'degraded'
      }>
      get(input: {
        runId: string
        cursor?: string
      }): Promise<{ run: RunSummary; stages: Stage[]; cursor: string | null }>
    }
  }
  storage: {
    set(key: string, value: unknown): Promise<{ ok: true }>
    get(key: string): Promise<{ value: unknown }>
    keys(): Promise<{ keys: string[] }>
  }
}
export type Command = (context: Context, input: unknown) => unknown
export type Registry = {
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
  on(
    event: 'pipeline.run.changed',
    handler: (
      ctx: { panels: { publish(topic: string, data: unknown): Promise<{ delivered: number }> } },
      event: { runId: string; revision: string }
    ) => void | Promise<void>
  ): void
  command(id: string, handler: Command): void
}
export type Plugin = {
  prepare(registry: Registry): void | Promise<void>
  dispose?(): void | Promise<void>
}
export declare function definePlugin(definition: Plugin): Plugin
