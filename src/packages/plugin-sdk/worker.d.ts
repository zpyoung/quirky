export type RunSummary = {
  runId: string
  workstreamId: string
  status: 'running' | 'completed' | 'stopped'
  startedAt: string
  updatedAt: string
}
export type Stage = {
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
        limit?: number
        cursor?: string
      }): Promise<{ runs: RunSummary[]; cursor: string | null; coverage: 'current' }>
      get(input: {
        runId: string
        cursor?: string
      }): Promise<{ run: RunSummary; stages: Stage[]; cursor: string | null }>
    }
  }
  storage: {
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
