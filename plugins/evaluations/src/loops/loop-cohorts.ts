import { isCompleteQuality } from '@quirky/plugin-sdk/budget-reservations'
import { canonicalDigest } from '../evidence/canonical-digest'
import { boundedMeanInterval } from '../evidence/mean-interval'
import { exactRange, UNKNOWN_RANGE, type UnitRange } from '../evidence/unit-range'
import { median } from '../overview/run-overview'
import type { JudgedLoop } from './loop-outcomes'
import type { LoopSummary } from './loop-record'

/** Below this, a group of loops says nothing about its policy. */
export const LOOP_MINIMUM = { loops: 20, knownShare: 0.8 }
/** The error allowed at each end of a 95% range. */
const RANGE_TAIL = 0.025

/** What a person chose for the loop. While a handoff policy is set, the session policy does nothing. */
export function policyOf({ policy }: LoopSummary) {
  const { sessionPolicy, limits, edited: _edited, ...rest } = policy
  return {
    ...rest,
    sessionPolicy: policy.handoff === null ? sessionPolicy : null,
    limits: limits.toSorted()
  }
}

/** Loops that differ in any of these can't show what a policy does. */
export function conditionsOf({ objective, roles }: LoopSummary) {
  return { objective: objective.class, ...roles.worker, judge: roles.judge }
}

type Policy = ReturnType<typeof policyOf>
type Work = { taskClass: string; risk: string }
type Conditions = ReturnType<typeof conditionsOf> & Work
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
  isCompleteQuality(total.cost.quality) && total.assumedMicros === 0 ? total.cost.micros : null

const heldUp = ({ outcome }: Ended): UnitRange =>
  outcome.state === 'confirmed'
    ? exactRange(1)
    : outcome.state === 'failed'
      ? exactRange(0)
      : UNKNOWN_RANGE

/** The share that held up, as if every unknown one had failed, and as if every one had held up. */
function shareOf(loops: readonly Ended[], uncounted: number) {
  const units = [...loops.map(heldUp), ...Array.from({ length: uncounted }, () => UNKNOWN_RANGE)]
  const { low, high } = boundedMeanInterval(units, { min: 0, max: 1 }, RANGE_TAIL)
  return { low: low ?? 0, high: high ?? 1 }
}

function measure(policy: Policy, loops: readonly Ended[], uncounted: number) {
  const having = (state: string): number =>
    loops.filter(({ outcome }) => outcome.state === state).length
  const confirmed = having('confirmed')
  const failed = having('failed')
  const all = loops.length + uncounted
  return {
    policy,
    loops: loops.length,
    /** Loops with this policy that were left out. Leaving out only failures would flatter it. */
    uncounted,
    confirmed,
    failed,
    unknown: loops.length - confirmed - failed,
    share: shareOf(loops, uncounted),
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
  const uncounted = new Map<string, number>()
  const groups = new Map<
    string,
    { conditions: Conditions; policies: Map<string, { policy: Policy; loops: Ended[] }> }
  >()
  /** Without a known class of work it could belong to any class. */
  const placeOf = (summary: LoopSummary, policy: string, work: Work | null): string =>
    canonicalDigest('loop-place', [conditionsOf(summary), policy, work])
  for (const loop of judged) {
    const reason = leftOutFor(loop)
    const { summary, taskClass, risk } = loop
    if (!summary) {
      leave('loop_unreadable')
      continue
    }
    const policy = policyOf(summary)
    const policyKey = canonicalDigest('loop-policy', policy)
    const work = taskClass === null || risk === null ? null : { taskClass, risk }
    if (reason !== null || work === null) {
      leave(reason ?? 'work_unclassified')
      if (summary.purpose === 'live') {
        const place = placeOf(summary, policyKey, work)
        uncounted.set(place, (uncounted.get(place) ?? 0) + 1)
      }
      continue
    }
    const conditions = { ...conditionsOf(summary), ...work }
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
          .map(([key, { policy, loops }]) => {
            const { taskClass, risk } = conditions
            const places = [null, { taskClass, risk }].map((work) =>
              placeOf(loops[0].summary, key, work)
            )
            const leftOutHere = places.reduce((sum, at) => sum + (uncounted.get(at) ?? 0), 0)
            return measure(policy, loops, leftOutHere)
          })
          .sort((a, b) => b.loops - a.loops)
        return { conditions, policies: measured, ...verdictOf(measured) }
      })
      .sort((a, b) => b.policies[0].loops - a.policies[0].loops)
  }
}
