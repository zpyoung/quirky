import type { WatcherTickTrace } from '../../../shared/fork-heimdall/tick-trace'

export type DecisionTraceGroup = {
  representative: WatcherTickTrace
  oldestTrace: WatcherTickTrace
  count: number
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true
  }
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
    return false
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => valuesEqual(value, right[index]))
    )
  }
  const leftEntries = Object.entries(left)
  const rightEntries = new Map(Object.entries(right))
  if (leftEntries.length !== rightEntries.size) {
    return false
  }
  return leftEntries.every(
    ([key, value]) => rightEntries.has(key) && valuesEqual(value, rightEntries.get(key))
  )
}

// a wait's age moves every tick; the card shows the newest one
function withoutWaitAge(snapshot: WatcherTickTrace['snapshot']): unknown {
  const reports = snapshot?.blockedOperations
  return Array.isArray(reports)
    ? {
        ...snapshot,
        blockedOperations: reports.map((report: unknown) =>
          typeof report === 'object' && report !== null ? { ...report, waitAgeMs: null } : report
        )
      }
    : snapshot
}

function sameGateContent(left: WatcherTickTrace['gate'], right: WatcherTickTrace['gate']): boolean {
  if (left === null || right === null) {
    return left === right
  }
  switch (left.verdict) {
    case 'allow':
      return right.verdict === 'allow'
    case 'escalate':
      return right.verdict === 'escalate' && left.reason === right.reason
    case 'hold':
      return (
        right.verdict === 'hold' &&
        left.reason === right.reason &&
        valuesEqual(left.escalation?.approvalScope, right.escalation?.approvalScope)
      )
  }
}

function sameSubstantiveContent(left: WatcherTickTrace, right: WatcherTickTrace): boolean {
  // Ignore runner bookkeeping while retaining displayed semantics and complete action/scope identity.
  return (
    left.exitPath === right.exitPath &&
    left.contentIdentity === right.contentIdentity &&
    valuesEqual(withoutWaitAge(left.snapshot), withoutWaitAge(right.snapshot)) &&
    valuesEqual(left.decision, right.decision) &&
    valuesEqual(left.declined, right.declined) &&
    sameGateContent(left.gate, right.gate) &&
    valuesEqual(left.error, right.error)
  )
}

/** Groups only adjacent tick sequences and keeps the newest full trace as the displayed card. */
export function groupDecisionTraces(
  traces: readonly WatcherTickTrace[]
): readonly DecisionTraceGroup[] {
  const sorted = [...traces].sort((left, right) => right.seq - left.seq)
  const groups: DecisionTraceGroup[] = []
  for (const trace of sorted) {
    const current = groups.at(-1)
    if (
      current &&
      current.oldestTrace.seq === trace.seq + 1 &&
      sameSubstantiveContent(current.representative, trace)
    ) {
      current.oldestTrace = trace
      current.count += 1
    } else {
      groups.push({ representative: trace, oldestTrace: trace, count: 1 })
    }
  }
  return groups
}
