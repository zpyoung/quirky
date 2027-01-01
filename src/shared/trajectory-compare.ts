// Pairwise trajectory comparison by bounded alignment over normalized steps (FAB-71).

import type { TrajectoryEvent } from '../packages/plugin-sdk/trajectory'
import {
  billedSpend,
  compareSpendGroups,
  refKey,
  scopedAttemptSummaries,
  spendGroupKey,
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

function prefixSpend(
  summary: TrajectoryAttemptSummary,
  eventsById: ReadonlyMap<string, TrajectoryEvent>,
  prefixSteps: number
): TrajectorySpendGroup[] {
  return billedSpend(
    summary.steps
      .slice(0, prefixSteps)
      .flatMap((step) => step.events.flatMap((id) => eventsById.get(id) ?? []))
  )
}

type SpendPair = readonly [readonly TrajectorySpendGroup[], readonly TrajectorySpendGroup[]]

/** Both totals together, with the prefix they share counted once. */
function combinedSpend(
  [left, right]: SpendPair,
  [leftPrefix, rightPrefix]: SpendPair
): TrajectorySpendGroup[] {
  const groups = new Map([...left, ...right].map((group) => [spendGroupKey(group), group]))
  return [...groups]
    .map(([key, { currency, quality }]) => {
      const spentIn = (held: readonly TrajectorySpendGroup[]) => {
        const group = held.find((candidate) => spendGroupKey(candidate) === key)
        return { micros: BigInt(group?.micros ?? '0'), requests: group?.requests ?? 0 }
      }
      const [first, second] = [spentIn(left), spentIn(right)]
      const [firstShared, secondShared] = [spentIn(leftPrefix), spentIn(rightPrefix)]
      const sharedMicros =
        firstShared.micros < secondShared.micros ? firstShared.micros : secondShared.micros
      return {
        currency,
        quality,
        micros: (first.micros + second.micros - sharedMicros).toString(),
        requests:
          first.requests + second.requests - Math.min(firstShared.requests, secondShared.requests)
      }
    })
    .sort(compareSpendGroups)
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
        combined: combinedSpend(
          [left.spend, right.spend],
          [prefixSpend(left, eventsById, prefix), prefixSpend(right, eventsById, prefix)]
        )
      },
      coverage: {
        ...coverage,
        leftGaps: left.gaps.map((gap) => gap.reason),
        rightGaps: right.gaps.map((gap) => gap.reason)
      }
    }
  }
}
