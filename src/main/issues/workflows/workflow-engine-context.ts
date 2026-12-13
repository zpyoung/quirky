import { createHash, randomUUID } from 'node:crypto'
import type Database from '../../sqlite/sync-database'
import type { IssueActor } from '../../../shared/issues/issue-types'
import {
  writeMeta,
  type IssueStore,
  type IssueWriteOrigin,
  type IssueWriteScope
} from '../issue-store'
import type { IssuesService } from '../issues-service'
import type { AttentionPort, WorkflowRuntimePorts } from './workflow-launch-ports'

export type WorkflowOriginInput = Extract<IssueWriteOrigin, { kind: 'workflow' }>

/** The origin for engine writes that belong to no run: revisions, replay, time crossings. */
export const SYSTEM_ORIGIN: WorkflowOriginInput = {
  kind: 'workflow',
  runId: '',
  stepId: null,
  lineage: { runId: '', stepId: '', depth: 0 }
}

/** Who the activity and events name when the engine itself acts. */
export const WORKFLOW_ACTOR: IssueActor = { kind: 'unknown-agent' }

export const DAY_MS = 86_400_000
export const HOUR_MS = 3_600_000
export const META_PAUSED = 'workflows.paused'
export const META_HOST_MAX = 'workflows.host_max_active'
export const META_LAST_TICK = 'workflows.last_tick_at'
export const MAX_CHAIN_DEPTH = 3
const DEFAULT_HOST_MAX = 4

export type EngineContext = {
  store: IssueStore
  service: IssuesService
  now(): number
  ports(): WorkflowRuntimePorts | null
  log(message: string, error?: unknown): void
  /** When each review was last probed, so the tick asks at most once per interval. */
  probedAt: Map<string, number>
}

/** Side effects that must only happen once their transaction has committed. */
export class TxEffects {
  private readonly pending: (() => void)[] = []

  constructor(private readonly ports: () => WorkflowRuntimePorts | null) {}

  add(effect: () => void): void {
    this.pending.push(effect)
  }

  /** Calls the attention port after commit; skipped while no ports are bound. */
  attention(call: (port: AttentionPort) => void): void {
    this.pending.push(() => {
      const port = this.ports()?.attention
      if (port) {
        call(port)
      }
    })
  }

  flush(log: EngineContext['log']): void {
    for (const effect of this.pending.splice(0)) {
      try {
        effect()
      } catch (error) {
        log('post-commit effect failed', error)
      }
    }
  }
}

/** Runs one engine transaction through the service, then runs the effects it queued. */
export function writeTx<T>(
  ctx: EngineContext,
  origin: WorkflowOriginInput,
  work: (scope: IssueWriteScope, fx: TxEffects) => T
): T {
  const fx = new TxEffects(ctx.ports)
  const { value } = ctx.service.writeForWorkflow(origin, (scope) => work(scope, fx))
  fx.flush(ctx.log)
  return value
}

/** The origin for a write made on behalf of a run's step; filed issues sit one level deeper. */
export function runOrigin(
  db: Database.Database,
  run: { id: string; issueUid: string },
  stepId: string | null
): WorkflowOriginInput {
  const row = db.prepare('SELECT automation_depth FROM issues WHERE uid = ?').get(run.issueUid)
  const depth = row ? Number(row.automation_depth) : 0
  return {
    kind: 'workflow',
    runId: run.id,
    stepId,
    lineage: { runId: run.id, stepId: stepId ?? '', depth: depth + 1 }
  }
}

export function newId(prefix: 'wfr' | 'wfo' | 'wf' | 'rsv'): string {
  return `${prefix}_${randomUUID().replaceAll('-', '')}`
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export function isPaused(db: Database.Database): boolean {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_PAUSED)
  return row?.value === '1'
}

export function hostMaxActive(db: Database.Database): number {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_HOST_MAX)
  const parsed = Number(row?.value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_HOST_MAX
}

export function setMeta(scope: IssueWriteScope, key: string, value: string): void {
  writeMeta(scope.db, key, value)
}

/** Parses a `<n>d` or `<n>h` timeout; anything else falls back to seven days. */
export function timeoutMs(timeout: string): number {
  const amount = Number.parseInt(timeout, 10)
  if (!Number.isFinite(amount) || amount <= 0) {
    return 7 * DAY_MS
  }
  return timeout.endsWith('h') ? amount * HOUR_MS : amount * DAY_MS
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
