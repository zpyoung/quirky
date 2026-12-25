import type { Inference, Outcome, SideName, Unknown } from './behavior-contract'
import { citeOf, type FoundChange, type FoundSide } from './found-change'
import { nameOf, pathName, type FunctionPair } from './function-matching'
import type { RetryPolicy } from './retry-policy'

type Policies = { before: RetryPolicy | null; after: RetryPolicy | null }

function side(policy: RetryPolicy | null, cites: FoundSide['cites'] = []): FoundSide | null {
  if (!policy) {
    return null
  }
  const { limit, delay, node, conditions, timer } = policy
  return {
    node,
    conditions,
    limit: limit && { value: limit.value, ...(limit.label ? { label: limit.label } : {}) },
    delay: { kind: delay.kind, ...(delay.ms === undefined ? {} : { ms: delay.ms }) },
    cites: [...cites, timer]
  }
}

/** Repeats that nothing the analyzer found will stop, as long as their condition holds. */
function polling({ byName, delay }: RetryPolicy): Inference {
  return {
    claim: 'sustained_polling',
    basis: 'conditional',
    assumptions: [
      'condition_keeps_holding',
      'no_unmodeled_exit',
      ...(byName ? ['target_matched_by_name' as const] : [])
    ],
    ...(delay.ms === undefined || !delay.proven ? {} : { delayMs: delay.ms })
  }
}

function unknowns({ before, after }: Policies): Unknown[] {
  return [before, after].flatMap((policy, at): Unknown[] => {
    if (!policy) {
      return []
    }
    const { limit, delay, node, timer, doubts } = policy
    const side: SideName = at === 0 ? 'before' : 'after'
    const { path } = node.module
    return [
      ...(limit && !limit.proven
        ? [{ side, reason: 'limit_source_unproven', path, range: limit.term.range } as const]
        : []),
      ...(delay.proven
        ? []
        : [{ side, reason: 'delay_source_unproven', path, range: timer.range } as const]),
      ...doubts.map(({ reason, call }) => ({
        side,
        reason,
        path: call.module.path,
        range: call.module.facts.calls[call.at]!.range
      }))
    ]
  })
}

/** What the timer runs again. */
function repeated({ before, after }: Policies): Outcome {
  const at = (policy: RetryPolicy) => ({
    path: policy.node.module.path,
    range: citeOf(policy.node).range
  })
  return {
    kind: 'function',
    name: nameOf((after ?? before)!.node),
    change: !before ? 'added' : !after ? 'removed' : 'touched',
    ...(before ? { before: at(before) } : {}),
    ...(after ? { after: at(after) } : {})
  }
}

function compared(policies: { before: RetryPolicy; after: RetryPolicy }): FoundChange[] {
  const { before, after } = policies
  const base = {
    basis: 'name' as const,
    outcomes: [repeated(policies)],
    outside: true,
    unknowns: unknowns(policies)
  }
  const changes: FoundChange[] = []
  const unbounded = after.limit === null
  if (before.limit?.value !== after.limit?.value) {
    changes.push({
      ...base,
      kind: 'retry_limit_changed',
      before: side(before, before.limit?.cites),
      after: side(after, after.limit?.cites ?? after.delay.cites),
      inferred: unbounded ? [polling(after)] : []
    })
  }
  const known = (policy: RetryPolicy) => new Set(policy.terms.map(({ key }) => key))
  const [old, now] = [known(before), known(after)]
  const gone = before.terms.filter(({ key }) => !now.has(key))
  const come = after.terms.filter(({ key }) => !old.has(key))
  if (gone.length + come.length > 0) {
    changes.push({
      ...base,
      kind: 'retry_condition_changed',
      before: side(
        before,
        gone.map(({ cite }) => cite)
      ),
      after: side(
        after,
        come.map(({ cite }) => cite)
      ),
      inferred: unbounded && come.length > 0 ? [polling(after)] : []
    })
  }
  if (before.delay.kind !== after.delay.kind || before.delay.ms !== after.delay.ms) {
    changes.push({
      ...base,
      kind: 'retry_delay_changed',
      before: side(before, before.delay.cites),
      after: side(after, after.delay.cites),
      inferred: []
    })
  }
  return changes
}

/** What changed about the timers that make a function run again. */
export function retryChanges(
  before: readonly RetryPolicy[],
  after: readonly RetryPolicy[],
  pairs: readonly FunctionPair[]
): FoundChange[] {
  const counterparts = new Map(pairs.map((pair) => [pathName(pair.before), pathName(pair.after)]))
  const left = [...after]
  const matched = before.map((policy): Policies => {
    const name = counterparts.get(pathName(policy.node))
    const at = left.findIndex(({ node }) => pathName(node) === name)
    return { before: policy, after: at === -1 ? null : left.splice(at, 1)[0]! }
  })
  return [...matched, ...left.map((policy): Policies => ({ before: null, after: policy }))].flatMap(
    (policies): FoundChange[] => {
      const { before: old, after: now } = policies
      if (old && now) {
        return compared({ before: old, after: now })
      }
      const only = (now ?? old)!
      const cites = [...(only.limit?.cites ?? []), ...only.delay.cites]
      return [
        {
          kind: now ? 'retry_added' : 'retry_removed',
          basis: 'none',
          before: side(old, cites),
          after: side(now, cites),
          outcomes: [repeated(policies)],
          outside: true,
          inferred: now && now.limit === null ? [polling(now)] : [],
          unknowns: unknowns(policies)
        }
      ]
    }
  )
}
