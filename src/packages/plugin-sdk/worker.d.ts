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
export type Context = {
  contracts: Readonly<Record<string, number>>
  pipelines: {
    runs: {
      list(input?: {
        status?: RunSummary['status']
        limit?: number
        cursor?: string
      }): Promise<{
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
