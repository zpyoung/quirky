import { canonicalDigest } from '../evidence/canonical-digest'
import { median } from '../overview/run-overview'
import { estimateShare } from '../verification/share-interval'
import type { JudgedLoop } from './loop-outcomes'
import type { LoopSummary } from './loop-record'

/** Below this, a group of loops says nothing about its policy. */
export const LOOP_MINIMUM = { loops: 20, knownShare: 0.8 }

/** What a person chose for the loop. While a handoff policy is set, the session policy does nothing. */
function policyOf({ policy }: LoopSummary) {
  const { sessionPolicy, limits, edited: _edited, ...rest } = policy
  return {
    ...rest,
    sessionPolicy: policy.handoff === null ? sessionPolicy : null,
    limits: limits.toSorted()
  }
}

/** Loops that differ in any of these can't show what a policy does. */
function conditionsOf({ objective, roles }: LoopSummary) {
  return { objective: objective.class, ...roles.worker, judge: roles.judge }
}

type Policy = ReturnType<typeof policyOf>
type Conditions = ReturnType<typeof conditionsOf> & { taskClass: string; risk: string }
type Ended = Pick<JudgedLoop, 'taskClass' | 'risk' | 'outcome'> & { summary: LoopSummary }

/** Why a loop isn't compared, or null. */
function leftOutFor({ summary, isUnreadable }: JudgedLoop): string | null {
  if (!summary) {
    return 'loop_unreadable'
  }
  if (summary.state === 'open') {
    return isUnreadable ? 'loop_unreadable' : 'loop_open'
  }
  if (summary.purpose !== 'live') {
    return 'loop_not_live'
  }
  if (summary.roles.worker.model === null) {
    return 'model_unknown'
  }
  return summary.policy.edited ? 'policy_edited' : null
}

function known(values: readonly (number | null)[]) {
  const measured = values.flatMap((value) => value ?? [])
  return { median: median(measured), missing: values.length - measured.length }
}

/** An amount that the owner typed in, or that lacks a part, isn't what the loop cost. */
const costOf = ({ total }: LoopSummary): number | null =>
  total.cost.quality === 'partial' || total.assumedMicros > 0 ? null : total.cost.micros

function measure(policy: Policy, loops: readonly Ended[], unclassified: number) {
  const having = (state: string): number =>
    loops.filter(({ outcome }) => outcome.state === state).length
  const confirmed = having('confirmed')
  const failed = having('failed')
  // one without a class could belong here, and a person may have linked only the successes
  const all = loops.length + unclassified
  const low = estimateShare({ count: confirmed, of: all }).interval?.low ?? 0
  const high = estimateShare({ count: all - failed, of: all }).interval?.high ?? 100
  return {
    policy,
    loops: loops.length,
    unclassified,
    confirmed,
    failed,
    unknown: loops.length - confirmed - failed,
    /** As if every unknown one had failed, and as if every one had stayed fixed. */
    share: { low, high },
    isEnough:
      loops.length >= LOOP_MINIMUM.loops && (confirmed + failed) / all >= LOOP_MINIMUM.knownShare,
    cost: known(loops.map(({ summary }) => costOf(summary))),
    activeMs: known(loops.map(({ summary }) => summary.total.activeMs))
  }
}
export type PolicyMeasure = ReturnType<typeof measure>

/** One is ahead only if no reading of the unknown outcomes can undo it. */
function verdictOf(policies: readonly PolicyMeasure[]) {
  const enough = policies.filter(({ isEnough }) => isEnough)
  if (enough.length < 2) {
    return { state: 'too-few' as const, ahead: null }
  }
  const ahead = enough.find((policy) =>
    enough.every((other) => other === policy || policy.share.low > other.share.high)
  )
  return ahead
    ? { state: 'ahead' as const, ahead: ahead.policy }
    : { state: 'no-clear-difference' as const, ahead: null }
}

/** Compares policies among loops with the same kind of goal, agent, work and risk. It picks none. */
export function compareLoops(judged: readonly JudgedLoop[]) {
  const leftOut: Record<string, number> = {}
  const leave = (reason: string): void => {
    leftOut[reason] = (leftOut[reason] ?? 0) + 1
  }
  const unclassified = new Map<string, number>()
  const groups = new Map<
    string,
    { conditions: Conditions; policies: Map<string, { policy: Policy; loops: Ended[] }> }
  >()
  const placeOf = (summary: LoopSummary, policy: string): string =>
    canonicalDigest('loop-place', [conditionsOf(summary), policy])
  for (const loop of judged) {
    const reason = leftOutFor(loop)
    const { summary, taskClass, risk } = loop
    if (reason !== null || !summary) {
      leave(reason ?? 'loop_unreadable')
      continue
    }
    const policy = policyOf(summary)
    const policyKey = canonicalDigest('loop-policy', policy)
    if (taskClass === null || risk === null) {
      leave('work_unclassified')
      const place = placeOf(summary, policyKey)
      unclassified.set(place, (unclassified.get(place) ?? 0) + 1)
      continue
    }
    const conditions = { ...conditionsOf(summary), taskClass, risk }
    const key = canonicalDigest('loop-conditions', conditions)
    const group = groups.get(key) ?? { conditions, policies: new Map() }
    const found = group.policies.get(policyKey) ?? { policy, loops: [] }
    found.loops.push({ ...loop, summary })
    group.policies.set(policyKey, found)
    groups.set(key, group)
  }
  return {
    minimum: LOOP_MINIMUM,
    leftOut: Object.entries(leftOut).map(([code, count]) => ({ code, count })),
    groups: [...groups.values()]
      .map(({ conditions, policies }) => {
        const measured = [...policies]
          .map(([key, { policy, loops }]) =>
            measure(policy, loops, unclassified.get(placeOf(loops[0].summary, key)) ?? 0)
          )
          .sort((a, b) => b.loops - a.loops)
        return { conditions, policies: measured, ...verdictOf(measured) }
      })
      .sort((a, b) => b.policies[0].loops - a.policies[0].loops)
  }
}
