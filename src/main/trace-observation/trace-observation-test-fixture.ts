import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import { TRAJECTORY_SCENARIOS } from '../../packages/plugin-sdk/trajectory-fixtures'
import type { TraceProjectCatalog } from './trace-session-scope'
import {
  TraceStoreOfflineError,
  type TraceDelivery,
  type TracePurgeNotice,
  type TraceStoreAdapter
} from './trace-store-adapter'

export const ALPHA = 'project:alpha'
export const BETA = 'project:beta'
export const ALPHA_WORKSPACE = 'repo_alpha::/work/alpha'
export const ALPHA_HOLDOUT = 'repo_alpha::/work/alpha-holdout'
export const BETA_WORKSPACE = 'repo_beta::/work/beta'

export const TRACE_CATALOG: TraceProjectCatalog = {
  projects: [
    { id: 'alpha', displayName: 'Alpha', sourceRepoIds: ['repo_alpha'] },
    { id: 'beta', displayName: 'Beta', sourceRepoIds: ['repo_beta'] }
  ],
  folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
  worktrees: [
    { id: ALPHA_WORKSPACE, repoId: 'repo_alpha', projectId: null, branch: 'refs/heads/main' },
    { id: ALPHA_HOLDOUT, repoId: 'repo_alpha', projectId: null, branch: 'refs/heads/holdout' },
    { id: BETA_WORKSPACE, repoId: 'repo_beta', projectId: null, branch: 'refs/heads/main' }
  ]
}

const TOOL_START = TRAJECTORY_SCENARIOS.flatMap(({ deliveries }) => deliveries).find(
  (event) => event.type === 'tool' && event.phase === 'started'
)!

/** A tool call as a producer would send it, in the scope that `open` gave it. */
export function toolEvent(
  id: string,
  scope: { project: string; host: string; session: string },
  observedAt: number,
  fields: Record<string, unknown> = {}
): TrajectoryEvent {
  return {
    ...TOOL_START,
    id,
    observedAt: new Date(observedAt).toISOString(),
    ...fields,
    scope: { ...TOOL_START.scope, ...scope }
  }
}

type ExporterFile = {
  retries: TraceDelivery[]
  exported: TraceDelivery[]
  purges: TracePurgeNotice[]
}

/** An exporter whose queue is a file, so it outlives the host process as a real one would. */
export class FakeExporter implements TraceStoreAdapter {
  readonly id = 'fake.exporter'
  readonly holds = ['queue', 'index'] as const
  offline = false
  /** Set to hold a delivery open. The exporter has queued it by then. */
  hang: Promise<void> | null = null

  constructor(private readonly path: string) {
    if (!existsSync(path)) {
      this.write({ retries: [], exported: [], purges: [] })
    }
  }

  async deliver(delivery: TraceDelivery): Promise<void> {
    this.requireOnline()
    this.update((file) => file.retries.push(delivery))
    await this.hang
    this.flush()
  }

  async purge(notice: TracePurgeNotice): Promise<void> {
    this.requireOnline()
    const kept = ({ collection }: TraceDelivery): boolean =>
      !notice.collections.includes(collection)
    this.update((file) => {
      file.retries = file.retries.filter(kept)
      file.exported = file.exported.filter(kept)
      file.purges.push(notice)
    })
  }

  /** Sends what is queued, as the exporter's own retry would. */
  flush(): void {
    this.update((file) => {
      file.exported.push(...file.retries)
      file.retries = []
    })
  }

  read(): ExporterFile {
    return JSON.parse(readFileSync(this.path, 'utf8'))
  }

  text(): string {
    return readFileSync(this.path, 'utf8')
  }

  private requireOnline(): void {
    if (this.offline) {
      throw new TraceStoreOfflineError()
    }
  }

  private update(change: (file: ExporterFile) => void): void {
    const file = this.read()
    change(file)
    this.write(file)
  }

  private write(file: ExporterFile): void {
    writeFileSync(this.path, JSON.stringify(file))
  }
}
