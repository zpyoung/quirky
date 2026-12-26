// What one finished model call becomes in a trace: its usage, and the child or compaction it was.

import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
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
  previous: LastCall | null,
  revision: number
): TraceFactInput {
  const spent = fact.spent
  if (spent === null) {
    throw new Error('usage fact without a spend record')
  }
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
    missing: turnKey === null ? ['turn_not_known'] : [],
    actor: 'agent'
  }
}

export function modelCallFacts(
  fact: PiDurableModelCallFact,
  turnKey: string | null,
  previous: LastCall | null,
  revision: number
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
    facts.push(usageFact(fact, turnKey, previous, revision))
  }
  return facts
}
