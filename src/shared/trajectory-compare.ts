// Pairwise trajectory comparison by bounded alignment over normalized steps (FAB-71).

import { isTrajectoryUnknown, type TrajectoryEvent } from '../packages/plugin-sdk/trajectory'
import {
  refKey,
  scopedAttemptSummaries,
  trajectoryGate as gate,
  trajectoryUnavailable as unavailable
} from './trajectory-history'
import {
  TRAJECTORY_HISTORY_LIMITS,
  TRAJECTORY_HISTORY_VERSION,
  type TrajectoryAttemptRef,
  type TrajectoryAttemptSummary,
  type TrajectoryCompareAnswer,
  type TrajectoryHistoryScope,
  type TrajectorySpendGroup
} from './trajectory-history-contract'

function spendMap(
  groups: readonly TrajectorySpendGroup[]
): Map<string, { micros: bigint; requests: number }> {
  return new Map(
    groups.map((group) => [
      JSON.stringify([group.currency, group.quality]),
      { micros: BigInt(group.micros), requests: group.requests }
    ])
  )
}

function spendList(
  map: ReadonlyMap<string, { micros: bigint; requests: number }>
): TrajectorySpendGroup[] {
  return [...map.entries()]
    .map(([key, held]) => {
      // SAFETY: key was produced by JSON.stringify of currency and quality in this module
      const [currency, quality] = JSON.parse(key) as [string, string]
      return { currency, quality, micros: held.micros.toString(), requests: held.requests }
    })
    .sort(
      (left, right) =>
        left.currency.localeCompare(right.currency) || left.quality.localeCompare(right.quality)
    )
}

function prefixSpend(
  summary: TrajectoryAttemptSummary,
  eventsById: ReadonlyMap<string, TrajectoryEvent>,
  prefixSteps: number
): Map<string, { micros: bigint; requests: number }> {
  const groups = new Map<string, { micros: bigint; requests: number }>()
  for (const step of summary.steps.slice(0, prefixSteps)) {
    if (step.type !== 'usage') {
      continue
    }
    for (const id of step.events) {
      const event = eventsById.get(id)
      if (!event || event.type !== 'usage' || isTrajectoryUnknown(event.cost)) {
        continue
      }
      const key = JSON.stringify([event.cost.currency, event.cost.quality])
      const held = groups.get(key) ?? { micros: 0n, requests: 0 }
      held.micros += BigInt(/^\d+$/.test(event.cost.micros) ? event.cost.micros : '0')
      held.requests += 1
      groups.set(key, held)
    }
  }
  return groups
}

/** Longest common subsequence over normalized step keys, bounded by the caller's step cap. */
function lcsPairs(left: readonly string[], right: readonly string[]): [number, number][] {
  const rows = left.length
  const cols = right.length
  const table = Array.from({ length: rows + 1 }, () => Array.from({ length: cols + 1 }, () => 0))
  for (let row = rows - 1; row !== -1; row -= 1) {
    for (let col = cols - 1; col !== -1; col -= 1) {
      const nextRow = table[row + 1]
      const currentRow = table[row]
      if (!nextRow || !currentRow) {
        continue
      }
      currentRow[col] =
        left[row] === right[col]
          ? (nextRow[col + 1] ?? 0) + 1
          : Math.max(nextRow[col] ?? 0, currentRow[col + 1] ?? 0)
    }
  }
  const pairs: [number, number][] = []
  let row = 0
  let col = 0
  while (row !== rows && col !== cols) {
    if (left[row] === right[col]) {
      pairs.push([row, col])
      row += 1
      col += 1
    } else if ((table[row + 1]?.[col] ?? 0) >= (table[row]?.[col + 1] ?? 0)) {
      row += 1
    } else {
      col += 1
    }
  }
  return pairs
}

/**
 * Pairwise comparison over normalized steps. Both refs must belong to the caller's scope: a ref
 * from another project is refused before any step is read, and an absent attempt is not zero.
 * The portable alignment is the reference; a backend DIFF may replace it only behind this shape.
 */
export function trajectoryCompareAttempts(
  events: readonly TrajectoryEvent[],
  scope: TrajectoryHistoryScope,
  leftRef: TrajectoryAttemptRef,
  rightRef: TrajectoryAttemptRef,
  signal?: AbortSignal
): TrajectoryCompareAnswer {
  const heldGate = gate(events, signal)
  if (heldGate) {
    return unavailable(heldGate.reason, heldGate.detail)
  }
  for (const ref of [leftRef, rightRef]) {
    if (ref.project !== scope.project || ref.host !== scope.host) {
      return unavailable('cross_project', 'Both attempts must belong to the caller scope.')
    }
  }
  const { summaries, eventsById, coverage } = scopedAttemptSummaries(events, scope)
  const left = summaries.find((summary) => refKey(summary.ref) === refKey(leftRef))
  const right = summaries.find((summary) => refKey(summary.ref) === refKey(rightRef))
  if (!left || !right) {
    return unavailable('not_found', 'One of these attempts is not in this scope.')
  }
  if (signal?.aborted) {
    return unavailable('cancelled', 'The caller cancelled this query.')
  }
  const cap = TRAJECTORY_HISTORY_LIMITS.maxCompareSteps
  const leftKeys = left.steps.slice(0, cap).map((step) => step.key)
  const rightKeys = right.steps.slice(0, cap).map((step) => step.key)
  const pairs = lcsPairs(leftKeys, rightKeys)
  const leftPaired = new Set(pairs.map(([row]) => row))
  const rightPaired = new Set(pairs.map(([, col]) => col))
  let prefix = 0
  while (
    prefix !== leftKeys.length &&
    prefix !== rightKeys.length &&
    leftKeys[prefix] === rightKeys[prefix]
  ) {
    prefix += 1
  }
  const evidenceCap = TRAJECTORY_HISTORY_LIMITS.maxEvidenceIds
  const evidenceAround = (summary: TrajectoryAttemptSummary, at: number): string[] => {
    const steps = [summary.steps[at - 1], summary.steps[at]].flatMap((step) =>
      step ? step.events : []
    )
    return [...new Set(steps)].slice(0, evidenceCap)
  }
  const leftTotal = spendMap(left.spend)
  const rightTotal = spendMap(right.spend)
  const leftPrefix = prefixSpend(left, eventsById, prefix)
  const rightPrefix = prefixSpend(right, eventsById, prefix)
  const combined = new Map<string, { micros: bigint; requests: number }>()
  for (const key of new Set([...leftTotal.keys(), ...rightTotal.keys()])) {
    const leftMicros = leftPrefix.get(key)?.micros ?? 0n
    const rightMicros = rightPrefix.get(key)?.micros ?? 0n
    const sharedMicros =
      leftMicros === rightMicros ? leftMicros : leftMicros > rightMicros ? rightMicros : leftMicros
    const sharedRequests = Math.min(
      leftPrefix.get(key)?.requests ?? 0,
      rightPrefix.get(key)?.requests ?? 0
    )
    combined.set(key, {
      micros:
        (leftTotal.get(key)?.micros ?? 0n) + (rightTotal.get(key)?.micros ?? 0n) - sharedMicros,
      requests:
        (leftTotal.get(key)?.requests ?? 0) + (rightTotal.get(key)?.requests ?? 0) - sharedRequests
    })
  }
  const onlyKeys = (
    keys: readonly string[],
    paired: ReadonlySet<number>
  ): { keys: string[]; total: number } => {
    const only = keys.flatMap((key, index) => (paired.has(index) ? [] : [key]))
    return { keys: only.slice(0, TRAJECTORY_HISTORY_LIMITS.maxResults), total: only.length }
  }
  return {
    status: 'ok',
    value: {
      version: TRAJECTORY_HISTORY_VERSION,
      scope,
      left: left.ref,
      right: right.ref,
      method: 'bounded-alignment',
      commonSteps: pairs.length,
      firstDivergence: {
        leftIndex: prefix === leftKeys.length ? null : prefix,
        rightIndex: prefix === rightKeys.length ? null : prefix,
        leftKey: leftKeys[prefix] ?? null,
        rightKey: rightKeys[prefix] ?? null
      },
      leftOnly: onlyKeys(leftKeys, leftPaired),
      rightOnly: onlyKeys(rightKeys, rightPaired),
      evidence: {
        leftEvents: evidenceAround(left, prefix),
        rightEvents: evidenceAround(right, prefix)
      },
      branchBoundary: { leftOrigin: left.origin, rightOrigin: right.origin },
      spend: {
        left: left.spend,
        right: right.spend,
        sharedPrefixSteps: prefix,
        combined: spendList(combined)
      },
      coverage: {
        ...coverage,
        leftGaps: left.gaps.map((gap) => gap.reason),
        rightGaps: right.gaps.map((gap) => gap.reason)
      }
    }
  }
}
