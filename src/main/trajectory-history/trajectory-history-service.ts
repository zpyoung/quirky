// The authorized history service (FAB-71/73/74): the one host path from a caller-bound grant
// to the portable query contract. Every operation re-collects through Observe, so a lost grant,
// an erase or a scope change between pages is answered on the next page, never carried over.
// Scope is derived here from the collected events themselves; callers never supply a project.

import type {
  TrajectoryEvent,
  TrajectoryHistoryPage,
  TrajectoryStore
} from '../../packages/plugin-sdk/trajectory'
import { trajectoryCompareAttempts } from '../../shared/trajectory-compare'
import {
  trajectoryCohortCounts,
  trajectoryPatternSearch,
  trajectoryTimeline
} from '../../shared/trajectory-history-query'
import {
  findSimilarAttempts,
  type TrajectorySimilarAnswer,
  type TrajectorySimilarQuery
} from '../../shared/trajectory-similarity'
import type {
  TrajectoryAttemptRef,
  TrajectoryCohortAnswer,
  TrajectoryCompareAnswer,
  TrajectoryHistoryAnswerOf,
  TrajectoryHistoryScope,
  TrajectoryPatternAnswer,
  TrajectoryTimelineQuery,
  TrajectoryUnavailableReason
} from '../../shared/trajectory-history-contract'
import type { TraceSpend } from '../../shared/trace-cost'
import { traceCostReport } from '../trace-observation/trace-cost-report'
import { TraceObservationError } from '../trace-observation/trace-observation-error'
import type {
  TraceObservationService,
  TraceSessionCaller
} from '../trace-observation/trace-observation-service'
export type TrajectoryHistoryCaller =
  | { kind: 'session'; sessionId: string }
  | { kind: 'person'; project: string; agent: string }

export type TrajectoryCollectResult =
  | { status: 'ok'; events: TrajectoryEvent[] }
  | { status: 'unavailable'; reason: TrajectoryUnavailableReason; detail: string }

export type TrajectoryHistorySource = (
  caller: TrajectoryHistoryCaller,
  signal: AbortSignal
) => Promise<TrajectoryCollectResult>

export type TrajectoryHistoryServiceDeps = {
  collect: TrajectoryHistorySource
  timeoutMs?: number
  /** The stored name of the caller's own session, excluded from similar-attempt results. */
  sessionHandleOf?: (caller: TrajectoryHistoryCaller) => Promise<string | null>
}

export type TrajectoryHistoryCost =
  | { status: 'ok'; spend: TraceSpend; eventsScanned: number }
  | { status: 'unavailable'; reason: TrajectoryUnavailableReason; detail: string }

const DEFAULT_TIMEOUT_MS = 10_000
const MAX_COLLECTED_EVENTS = 20_000

const REFUSAL_REASONS: Readonly<Record<string, TrajectoryUnavailableReason>> = {
  not_enabled: 'history_disabled',
  collection_closed: 'revoked',
  session_unproven: 'revoked',
  cross_project: 'cross_project',
  workspace_out_of_scope: 'revoked',
  branch_out_of_scope: 'revoked',
  held_out: 'revoked',
  storage_unavailable: 'database_absent',
  project_not_found: 'not_found',
  workspace_not_found: 'not_found',
  store_not_found: 'not_found',
  scope_unresolved: 'history_disabled',
  version_unsupported: 'storage_unavailable'
}

function refused(
  reason: TrajectoryUnavailableReason,
  detail: string
): { status: 'unavailable'; reason: TrajectoryUnavailableReason; detail: string } {
  return { status: 'unavailable', reason, detail }
}

function basisOf(error: unknown): TrajectoryCollectResult {
  if (error instanceof TraceObservationError) {
    const reason = REFUSAL_REASONS[error.refusal] ?? 'storage_unavailable'
    return refused(reason, `History is unavailable (${error.refusal}).`)
  }
  return refused('storage_unavailable', 'History could not be read on this host.')
}

/** Observe is the consent, redaction and deletion owner; its collection is the only agent source. */
export function observeHistorySource(
  service: TraceObservationService,
  recordOf: (sessionId: string) => TraceSessionCaller['record'] | null
): TrajectoryHistorySource {
  return async (caller) => {
    try {
      if (caller.kind === 'session') {
        const record = recordOf(caller.sessionId)
        if (!record) {
          return refused('revoked', 'This session could not be proved on this host.')
        }
        // The harness bridge is bound to this chat's own process; the record is derived, never named.
        const collected = await service.collectedAsSession({ record, holdsProof: true })
        return { status: 'ok', events: collected.events }
      }
      const collected = await service.collectedAsPerson(caller.project, caller.agent)
      return { status: 'ok', events: collected.events }
    } catch (error) {
      return basisOf(error)
    }
  }
}

/**
 * The same collected events through a TrajectoryStore history reader (TrajectDB or the in-memory
 * fallback). Parity is proven against Observe with this source; it is never wired for agents,
 * because a store alone carries no grant.
 */
export function trajectoryStoreHistorySource(
  store: TrajectoryStore,
  project: string,
  host: string
): TrajectoryHistorySource {
  return async (_caller, signal) => {
    const events: TrajectoryEvent[] = []
    let cursor: string | null = null
    try {
      for (;;) {
        if (signal.aborted) {
          return refused('cancelled', 'The caller cancelled this query.')
        }
        const page: TrajectoryHistoryPage = await store.history.read({
          project,
          host,
          cursor,
          limit: 256
        })
        if (page.status === 'reset') {
          return refused('storage_unavailable', 'The store cursor was reset.')
        }
        events.push(...page.events)
        if (events.length > MAX_COLLECTED_EVENTS) {
          return refused('too_large', 'This scope holds more events than one query may scan.')
        }
        cursor = page.cursor
        if (!page.more) {
          break
        }
      }
      return { status: 'ok', events }
    } catch {
      return refused('storage_unavailable', 'The trajectory store could not be read.')
    }
  }
}

function scopeOf(events: readonly TrajectoryEvent[]): TrajectoryHistoryScope {
  const first = events[0]
  return first
    ? { project: first.scope.project, host: first.scope.host }
    : { project: '', host: '' }
}

export class TrajectoryHistoryService {
  constructor(private readonly deps: TrajectoryHistoryServiceDeps) {}

  private async collect(
    caller: TrajectoryHistoryCaller,
    signal?: AbortSignal
  ): Promise<
    | { status: 'ok'; events: TrajectoryEvent[]; scope: TrajectoryHistoryScope }
    | { status: 'unavailable'; reason: TrajectoryUnavailableReason; detail: string }
  > {
    const timeoutMs = this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const controller = new AbortController()
    let timedOut = false
    const onAbort = (): void => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    timer.unref?.()
    try {
      const { promise: aborted, resolve: fireAbort } = Promise.withResolvers<string>()
      const onFire = (): void => fireAbort('aborted')
      controller.signal.addEventListener('abort', onFire, { once: true })
      const collecting = this.deps
        .collect(caller, controller.signal)
        .catch(() => refused('storage_unavailable', 'History could not be read on this host.'))
      const collected = await Promise.race([collecting, aborted.then(() => null)])
      controller.signal.removeEventListener('abort', onFire)
      if (collected === null || controller.signal.aborted) {
        return refused(
          timedOut ? 'timeout' : 'cancelled',
          timedOut ? 'History took too long to read.' : 'The caller cancelled this query.'
        )
      }
      if (collected.status === 'unavailable') {
        return collected
      }
      if (collected.events.length > MAX_COLLECTED_EVENTS) {
        return refused('too_large', 'This scope holds more events than one query may scan.')
      }
      return { status: 'ok', events: collected.events, scope: scopeOf(collected.events) }
    } catch {
      return refused('storage_unavailable', 'History could not be read on this host.')
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  async timeline(
    caller: TrajectoryHistoryCaller,
    query: TrajectoryTimelineQuery
  ): Promise<TrajectoryHistoryAnswerOf> {
    const collected = await this.collect(caller, query.signal)
    if (collected.status === 'unavailable') {
      return collected
    }
    return trajectoryTimeline(collected.events, collected.scope, {
      ...query,
      signal: query.signal
    })
  }

  async patternSearch(
    caller: TrajectoryHistoryCaller,
    pattern: unknown,
    signal?: AbortSignal
  ): Promise<TrajectoryPatternAnswer> {
    const collected = await this.collect(caller, signal)
    if (collected.status === 'unavailable') {
      return collected
    }
    return trajectoryPatternSearch(collected.events, collected.scope, pattern, signal)
  }

  async cohort(
    caller: TrajectoryHistoryCaller,
    groupBy: string,
    signal?: AbortSignal
  ): Promise<TrajectoryCohortAnswer> {
    const collected = await this.collect(caller, signal)
    if (collected.status === 'unavailable') {
      return collected
    }
    return trajectoryCohortCounts(collected.events, collected.scope, groupBy, signal)
  }

  async compare(
    caller: TrajectoryHistoryCaller,
    left: { run: string; attempt: string },
    right: { run: string; attempt: string },
    signal?: AbortSignal
  ): Promise<TrajectoryCompareAnswer> {
    const collected = await this.collect(caller, signal)
    if (collected.status === 'unavailable') {
      return collected
    }
    const scope = collected.scope
    function refOf(part: { run: string; attempt: string }): TrajectoryAttemptRef {
      return {
        project: scope.project,
        host: scope.host,
        run: part.run,
        attempt: part.attempt
      }
    }
    return trajectoryCompareAttempts(
      collected.events,
      collected.scope,
      refOf(left),
      refOf(right),
      signal
    )
  }

  async cost(
    caller: TrajectoryHistoryCaller,
    signal?: AbortSignal
  ): Promise<TrajectoryHistoryCost> {
    const collected = await this.collect(caller, signal)
    if (collected.status === 'unavailable') {
      return collected
    }
    return {
      status: 'ok',
      spend: traceCostReport(collected.events, null).total,
      eventsScanned: collected.events.length
    }
  }

  async sessionHandle(caller: TrajectoryHistoryCaller): Promise<string | null> {
    try {
      return (await this.deps.sessionHandleOf?.(caller)) ?? null
    } catch {
      return null
    }
  }

  async similar(
    caller: TrajectoryHistoryCaller,
    query: TrajectorySimilarQuery
  ): Promise<TrajectorySimilarAnswer> {
    const collected = await this.collect(caller, query.signal)
    if (collected.status === 'unavailable') {
      return collected
    }
    return findSimilarAttempts(collected.events, collected.scope, query)
  }

  async recoveries(
    caller: TrajectoryHistoryCaller,
    query: TrajectorySimilarQuery
  ): Promise<TrajectorySimilarAnswer> {
    return this.similar(caller, { ...query, requireVerified: true })
  }
}
