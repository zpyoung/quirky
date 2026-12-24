import type {
  ExportedRunSummary,
  ExportedStageDetail
} from '../../../../../plugins/pipelines/src/contracts/pipelines-exports-v1'
import type { AgentJournalCursor } from '../../../../../src/shared/agent-session-journal-types'

export type RunDetail = { run: ExportedRunSummary; stages: ExportedStageDetail[] }

/** What one observer has on screen: every run in the project and one inspected run. */
export type RunView = { runs: Record<string, ExportedRunSummary>; detail: RunDetail | null }

/** The journal's epoch-qualified cursor, reused so resume follows the same rules. */
export type ViewCursor = AgentJournalCursor

export type ProjectCommit = { projectKey: string; runId: string; sequence: number }

export type RunReads = {
  /** Position of the newest committed change, counted per project. */
  sequence(projectKey: string): number
  listPage(
    projectKey: string,
    cursor: string | null
  ): { runs: ExportedRunSummary[]; cursor: string | null }
  summary(projectKey: string, runId: string): ExportedRunSummary | null
  detail(projectKey: string, runId: string): RunDetail | null
}

export type ObserverLink = {
  readonly open: boolean
  /** Host to observer. Resolves on arrival, or false once the connection is gone. */
  transmit(payload: string): Promise<boolean>
  /** Observer to host and back. `answer` runs on the host. */
  request(body: string, answer: () => string): Promise<string | null>
  /** Waits for the reader, then runs `apply`, which returns the newest sequence now shown. */
  render(apply: () => number): Promise<boolean>
  acknowledge(): Promise<boolean>
  wait(durationMs: number): Promise<boolean>
  /** Counts host or observer compute towards the next render's latency. */
  work<T>(operation: () => T): T
}

export type ArmHost = {
  reads: RunReads
  granted(observerId: string, projectKey: string): boolean
}

export type ObserverRequest = { observerId: string; projectKey: string; selectedRunId: string }

export type RunObserver = {
  connect(link: ObserverLink): void
  /** The connection is gone. The observer keeps its view and cursor. */
  disconnect(): void
  /** The grant is gone. The observer loses its view as well. */
  revoke(): void
  view(): RunView
  /** Undelivered work the host still holds for this observer. */
  queued(): number
}

export type SubscriptionArm = {
  /** The most `queued()` may ever return. */
  queueLimit: number
  observe(request: ObserverRequest): RunObserver
  committed(commit: ProjectCommit): void
  expireCursors(projectKey: string): void
  /** Subscriptions and projections the host still holds. */
  retained(): number
}

export type CreateArm = (host: ArmHost) => SubscriptionArm

export function emptyView(): RunView {
  return { runs: {}, detail: null }
}

export function requireGrant(host: ArmHost, request: ObserverRequest): void {
  if (!host.granted(request.observerId, request.projectKey)) {
    throw new Error('scope_denied')
  }
}
