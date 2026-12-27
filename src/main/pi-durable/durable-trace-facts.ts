// What committed Pi Durable facts become in a trace, and the bounded calls that carry them there.

import type { TrajectoryEvent, TrajectoryReceipt } from '../../packages/plugin-sdk/trajectory'
import type {
  TraceCollectionGate,
  TraceCollectionGrant,
  TraceCollectionScope
} from '../trajectory-capture/trace-collection-gate'
import { plainToken } from '../../shared/agent-trajectory/trajectory-token'
import type { PiDurableModelCallFact } from './durable-model-requests'

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9:._/@[\]-]{0,127}$/

const NOT_REPORTED = { unknown: 'not_reported' } as const
const TOKENS_NOT_REPORTED = { unknown: 'tokens_not_reported' } as const
const COST_NOT_REPORTED = { unknown: 'cost_not_reported' } as const
const TURN_NOT_KNOWN = { unknown: 'turn_not_known' } as const

// oxlint-disable-next-line typescript/consistent-indexed-object-style
export type FactBody = { [key: string]: unknown }
export type TurnValue = TrajectoryEvent['scope']['turn']
export type ParentValue = TrajectoryEvent['parentSpan']

export type TraceFactInput = {
  name: string
  revision: number
  body: FactBody
  turn: TurnValue
  span: string
  parentSpan: ParentValue
  missing: string[]
  actor: 'agent' | 'host' | 'unknown'
}

export type LastCall = { attempt: string; end: string }

function countOrUnknown(value: number | null): number | { unknown: string } {
  return value === null || !Number.isSafeInteger(value) || 0 > value ? TOKENS_NOT_REPORTED : value
}

function turnParent(turnKey: string | null): ParentValue {
  return turnKey === null ? TURN_NOT_KNOWN : `turn:${turnKey.slice(4)}`
}

function childFact(
  fact: PiDurableModelCallFact,
  turnKey: string | null,
  phase: 'started' | 'ended',
  outcome: string | null
): TraceFactInput {
  return {
    name: `child:${phase}:${fact.attempt}`,
    revision: 1,
    body: {
      type: 'child',
      phase,
      child: { unknown: 'child_session_not_reported' },
      ...(outcome === null ? {} : { outcome })
    },
    turn: turnKey === null ? TURN_NOT_KNOWN : turnKey,
    span: `child:${fact.attempt}`,
    parentSpan: turnParent(turnKey),
    missing: turnKey === null ? ['turn_not_known'] : [],
    actor: 'agent'
  }
}

function usageFact(
  fact: PiDurableModelCallFact,
  turnKey: string | null,
  previous: LastCall | null
): TraceFactInput {
  const spent = fact.spent
  if (spent === null) {
    throw new Error('usage fact without a spend record')
  }
  // Settled outranks unsettled; unsettled stays 1 because an older build's first settled row is
  // revision 1, and a repeated unsettled snapshot must never outrank and regress it to unknown.
  const revision = spent.state === 'settled' ? 2 : 1
  const settled =
    spent.state === 'settled' && spent.settledMicros !== null && spent.costKind === 'priced'
  return {
    name: `usage:${fact.attempt}`,
    revision,
    body: {
      type: 'usage',
      inference: fact.attempt,
      model: {
        provider: plainToken(fact.provider) === null ? NOT_REPORTED : fact.provider,
        id: MODEL_ID.test(fact.servedModel ?? fact.model)
          ? (fact.servedModel ?? fact.model)
          : NOT_REPORTED
      },
      retryOf: previous && previous.end !== 'answered' ? previous.attempt : null,
      charge: 'new',
      tokens: {
        input: countOrUnknown(spent.usage.inputTokens),
        output: countOrUnknown(spent.usage.outputTokens),
        cacheRead: countOrUnknown(spent.usage.cacheReadTokens),
        cacheWrite: countOrUnknown(spent.usage.cacheWriteTokens),
        reasoning: TOKENS_NOT_REPORTED
      },
      cost: settled
        ? { currency: 'USD', micros: String(spent.settledMicros), quality: 'estimated' }
        : COST_NOT_REPORTED
    },
    turn: turnKey === null ? TURN_NOT_KNOWN : turnKey,
    span: `usage:${fact.attempt}`,
    parentSpan: turnParent(turnKey),
    missing: [
      ...(turnKey === null ? ['turn_not_known'] : []),
      ...(settled ? [] : ['cost_not_reported'])
    ],
    actor: 'agent'
  }
}

export function modelCallFacts(
  fact: PiDurableModelCallFact,
  turnKey: string | null,
  previous: LastCall | null
): TraceFactInput[] {
  const facts: TraceFactInput[] = []
  if (fact.kind === 'delegate') {
    facts.push(childFact(fact, turnKey, 'started', null))
    facts.push(
      childFact(fact, turnKey, 'ended', fact.end === 'answered' ? 'success' : 'interruption')
    )
  }
  if (fact.kind === 'compaction') {
    facts.push({
      name: `compaction:${fact.attempt}`,
      revision: 1,
      body: {
        type: 'compaction',
        trigger: NOT_REPORTED,
        tokensBefore: TOKENS_NOT_REPORTED,
        tokensAfter: TOKENS_NOT_REPORTED,
        outcome: fact.end === 'answered' ? 'success' : 'interruption'
      },
      turn: turnKey === null ? TURN_NOT_KNOWN : turnKey,
      span: `compaction:${fact.attempt}`,
      parentSpan: turnParent(turnKey),
      missing: turnKey === null ? ['turn_not_known'] : [],
      actor: 'agent'
    })
  }
  if (fact.spent) {
    facts.push(usageFact(fact, turnKey, previous))
  }
  return facts
}

/** Races one Observe call against a timeout; a late completion settles nothing twice. */
export async function boundedGate(
  gate: TraceCollectionGate,
  scope: TraceCollectionScope,
  timeoutMs: number
) {
  const pending = Promise.resolve(gate(scope))
  pending.catch(() => undefined)
  let rejectTimed: (error: Error) => void = () => {}
  const timeout = new Promise((_resolve, reject) => {
    rejectTimed = reject
  })
  const timer = setTimeout(() => rejectTimed(new Error('trace export timed out')), timeoutMs)
  timer.unref()
  try {
    const raced = await Promise.race([pending, timeout])
    // SAFETY: race widens to unknown; pending is the gate's own result.
    return raced as TraceCollectionGrant | null
  } finally {
    clearTimeout(timer)
  }
}

export async function boundedAccept(
  grant: TraceCollectionGrant,
  events: TrajectoryEvent[],
  timeoutMs: number
) {
  const pending = grant.accept(events)
  pending.catch(() => undefined)
  let rejectTimed: (error: Error) => void = () => {}
  const timeout = new Promise((_resolve, reject) => {
    rejectTimed = reject
  })
  const timer = setTimeout(() => rejectTimed(new Error('trace export timed out')), timeoutMs)
  timer.unref()
  try {
    const raced = await Promise.race([pending, timeout])
    // SAFETY: race widens to unknown; pending is the grant's own receipts.
    return raced as readonly { status: TrajectoryReceipt['status'] }[] | null
  } finally {
    clearTimeout(timer)
  }
}

export type CommittedTool = {
  tool: number
  name: string
  state: 'running' | 'completed' | 'failed'
}

export function toolFact(event: CommittedTool, run: number | null): TraceFactInput {
  const missing = ['tool_start']
  if (run === null) {
    missing.push('turn_not_known')
  }
  return {
    name: `tool:${event.tool}`,
    revision: 1,
    body: {
      type: 'tool',
      phase: 'ended',
      call: `tool:${event.tool}`,
      name: plainToken(event.name) === null ? { unknown: 'unreadable_name' } : event.name,
      outcome: event.state === 'failed' ? 'failure' : 'success',
      durationMs: { unknown: 'duration_not_reported' }
    },
    turn: run === null ? TURN_NOT_KNOWN : `run:${run}`,
    span: `tool:${event.tool}`,
    parentSpan: run === null ? TURN_NOT_KNOWN : `turn:${run}`,
    missing,
    actor: 'agent'
  }
}

export function settlementFact(
  run: number,
  reason: string | null,
  missing: string[]
): TraceFactInput {
  return {
    name: `settled-turn:${run}`,
    revision: 1,
    body: {
      type: 'settlement',
      target: 'turn',
      outcome: reason === null ? 'success' : reason === 'aborted' ? 'cancellation' : 'failure'
    },
    turn: `run:${run}`,
    span: `settled:${run}`,
    parentSpan: null,
    missing,
    actor: 'host'
  }
}

export function withdrawnFact(request: string): TraceFactInput {
  return {
    name: `withdrawn:${request}`,
    revision: 1,
    body: { type: 'intervention', action: 'stop' },
    turn: TURN_NOT_KNOWN,
    span: `withdrawn:${request}`,
    parentSpan: null,
    missing: ['turn_not_known'],
    actor: 'host'
  }
}

export function launchFact(
  generation: string,
  origin: 'new' | 'resume',
  producer: string
): TraceFactInput {
  return {
    name: `launch:${generation}`,
    revision: 1,
    body: {
      type: 'launch',
      agent: producer,
      model: { unknown: 'reported_per_request' },
      origin: { kind: origin }
    },
    turn: null,
    span: `launch:${generation}`,
    parentSpan: null,
    missing: [],
    actor: 'host'
  }
}
