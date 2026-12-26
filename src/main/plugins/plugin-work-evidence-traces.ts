import {
  deriveTraceAttemptFacts,
  traceAttemptFactsWire
} from '../../packages/plugin-sdk/trace-patterns.js'
import type { WorkSpend, WorkTrace } from '../../packages/plugin-sdk/work-evidence'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import type { AgentSessionSpend } from '../../shared/agent-session-spend'
import type { TraceSpend } from '../../shared/trace-cost'
import type { TraceObservationRefusal } from '../../shared/trace-observation'
import { endsPartlyCollectedTurn } from '../trace-observation/collected-trace-events'
import { TraceObservationError } from '../trace-observation/trace-observation-error'
import type { TraceObservationService } from '../trace-observation/trace-observation-service'
import type { SharedTrace } from '../trace-observation/trace-readers'

const TEXT_LIMIT = 256
export const workEvidenceText = (value: string): string => value.slice(0, TEXT_LIMIT)

export type SharedTraceState = SharedTrace | Exclude<WorkTrace['state'], 'recorded' | 'partial'>

function refusedTrace(refusal: TraceObservationRefusal | null): SharedTraceState {
  switch (refusal) {
    case 'not_enabled':
      return 'off'
    case 'held_out':
    case 'workspace_out_of_scope':
    case 'branch_out_of_scope':
    case 'cross_project':
      return 'not-shared'
    default:
      return 'unavailable'
  }
}

export async function sharedTrace(
  service: TraceObservationService | undefined,
  store: string,
  record: AgentSessionRecord
): Promise<SharedTraceState> {
  if (!service) {
    return 'off'
  }
  try {
    return (await service.readers.read(store, record)) ?? 'not-shared'
  } catch (error) {
    return refusedTrace(error instanceof TraceObservationError ? error.refusal : null)
  }
}

export function workTraceOf(
  trace: SharedTrace,
  native: string,
  startedAt: number,
  spends: ReadonlyMap<string, TraceSpend>
): WorkTrace {
  const attempt = trace.attemptName(native)
  const own = trace.events.filter(
    ({ scope }) => scope.session === trace.session && scope.attempt === attempt
  )
  if (own.length === 0) {
    return { state: trace.isPast(startedAt) ? 'expired' : 'missing' }
  }
  const isWhole = trace.isWholeSince(startedAt) && !own.some(endsPartlyCollectedTurn)
  const facts = deriveTraceAttemptFacts(trace.events, attempt, trace.run)
  return {
    state: isWhole ? 'recorded' : 'partial',
    collection: trace.collection,
    run: trace.run,
    attempt,
    events: own.length,
    lost: trace.lost,
    retainUntil: trace.retainUntil,
    spend: workSpend(spends.get(attempt)),
    interventions: isWhole
      ? own.filter(({ type }) => type === 'intervention').length
      : { unknown: 'trace_incomplete' },
    // Derived here, where the granted events already are; the plugin never reads raw events.
    ...(facts === null ? {} : { facts: traceAttemptFactsWire(facts) })
  }
}

function workSpend(spend: TraceSpend | undefined): WorkSpend {
  return {
    requests: spend?.requests ?? 0,
    unpriced: spend?.unpriced.requests ?? 0,
    prices: (spend?.prices ?? []).map(({ currency, micros, basis }) => ({
      currency,
      micros,
      basis: basis.kind,
      table:
        basis.kind === 'charge'
          ? null
          : workEvidenceText(
              typeof basis.table.version === 'string'
                ? `${basis.table.name} ${basis.table.version}`
                : basis.table.name
            )
    }))
  }
}

/** A specialist's program sends no events, so its agent's own count of the cost stands in. It is
 *  shared, erased and expired with the trace of the chat that delegated to it. */
export function specialistTrace(
  lead: SharedTrace,
  native: string,
  startedAt: number,
  spend: AgentSessionSpend | null
): WorkTrace {
  const isCovered = lead.events.some(({ scope }) => scope.session === lead.session)
  if (!spend || !isCovered || !lead.isWholeSince(startedAt)) {
    return { state: lead.isPast(startedAt) ? 'expired' : 'missing' }
  }
  return {
    state: 'recorded',
    collection: lead.collection,
    run: lead.run,
    attempt: lead.attemptName(native),
    events: 0,
    lost: lead.lost,
    retainUntil: lead.retainUntil,
    spend: {
      requests: 1,
      unpriced: spend.isMissing || !spend.isKnown ? 1 : 0,
      prices: spend.isKnown
        ? [{ currency: 'USD', micros: spend.micros, basis: 'estimate', table: null }]
        : []
    },
    interventions: { unknown: 'not_traced' }
  }
}
