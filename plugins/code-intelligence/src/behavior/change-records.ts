import { digestOf } from '../content-digest'
import { EXTRACTOR_VERSION } from '../extraction/module-facts'
import { siteAt } from '../flow/flow-edge'
import {
  COMPARER,
  changeKind,
  type BehaviorChange,
  type ConditionView,
  type ObservedSide,
  type SideCitation,
  type SideName
} from './behavior-contract'
import type { Callers } from './caller-paths'
import type { Cited, FoundChange, FoundSide } from './found-change'
import { nameOf } from './function-matching'
import type { NamedValues } from './named-values'

const MAX_CITATIONS = 12
const MAX_CONDITIONS = 8
const MAX_TERMS = 8
const MAX_OUTCOMES = 16
const MAX_UNKNOWNS = 8
const MAX_CANDIDATES = 8

type Materiality = BehaviorChange['materiality']
const MATERIALITY = ['high', 'medium', 'low'] as const satisfies readonly Materiality[]

const ALWAYS_HIGH: ReadonlySet<string> = new Set([
  'retry_limit_changed',
  'retry_condition_changed',
  'retry_delay_changed',
  'retry_added',
  'retry_removed',
  'catch_removed',
  'guard_inverted',
  'write_added',
  'write_removed'
])

/** One change with a stable identity and a rank, before anything is looked up around it. */
export type RankedChange = { found: FoundChange; id: string; materiality: Materiality }

function materialityOf({ kind, outside, outcomes }: FoundChange): Materiality {
  if (ALWAYS_HIGH.has(kind)) {
    return 'high'
  }
  if (kind === 'function_moved') {
    return 'low'
  }
  if (kind === 'step_moved') {
    return outcomes.some(({ change }) => change === 'conditional') ? 'medium' : 'low'
  }
  if (kind === 'function_added') {
    return outside ? 'medium' : 'low'
  }
  return outside ? 'high' : 'medium'
}

function citation(side: SideName, { module, range, role }: Cited): SideCitation {
  const { path, contentDigest } = module
  return { side, role, path, contentDigest, range }
}

function citationsOf(side: SideName, cites: readonly Cited[]): SideCitation[] {
  const unique = new Map(
    cites.map((one) => [[one.module.path, one.role, ...one.range].join(' '), citation(side, one)])
  )
  return [...unique.values()]
}

/** Equal for equal files and claims, so another index of the same source gives the same IDs. */
function idOf({ kind, basis, candidates, before, after, outcomes, inferred }: FoundChange): string {
  const side = (name: SideName, found: FoundSide | null) =>
    found && [
      siteAt(found.node).path,
      nameOf(found.node),
      citationsOf(name, found.cites),
      found.limit ?? null,
      found.delay ?? null,
      found.handling ?? null,
      found.order ?? null
    ]
  return digestOf([
    COMPARER,
    EXTRACTOR_VERSION,
    kind,
    basis,
    (candidates ?? []).map(({ side: name, node }) => [name, node.module.path, nameOf(node)]),
    side('before', before),
    side('after', after),
    outcomes,
    inferred
  ])
}

function compare(a: string | number, b: string | number): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function rankedChanges(changes: readonly FoundChange[]): RankedChange[] {
  const ranked = new Map<string, RankedChange>()
  for (const found of changes) {
    const id = idOf(found)
    ranked.set(id, { found, id, materiality: materialityOf(found) })
  }
  const place = ({ found: { before, after } }: RankedChange) => {
    const side = (after ?? before)!
    return { path: side.node.module.path, line: side.cites[0]?.range[0] ?? 0 }
  }
  return [...ranked.values()].sort((a, b) => {
    const [left, right] = [place(a), place(b)]
    return (
      MATERIALITY.indexOf(a.materiality) - MATERIALITY.indexOf(b.materiality) ||
      changeKind.options.indexOf(a.found.kind) - changeKind.options.indexOf(b.found.kind) ||
      compare(left.path, right.path) ||
      left.line - right.line ||
      compare(a.id, b.id)
    )
  })
}

function cut<T, K extends string>(name: K, list: readonly T[], limit: number) {
  const omitted = list.length - limit
  return {
    kept: list.slice(0, limit),
    omitted: omitted > 0 ? { [name]: omitted } : {}
  }
}

export function conditionsOf(
  { conditions }: Pick<FoundSide, 'conditions'>,
  values: NamedValues
): Pick<ObservedSide, 'conditions' | 'conditionsOmitted'> {
  const unique = new Map(
    conditions.map((one) => [`${one.module.path} ${one.condition.range.join(' ')}`, one])
  )
  const rows = cut('conditionsOmitted', [...unique.values()], MAX_CONDITIONS)
  return {
    conditions: rows.kept.map(({ module, condition }): ConditionView => {
      const { kind, holds, earlyExit, guard, range } = condition
      const asked = guard === null ? null : module.facts.guards[guard]!.condition
      const all = asked?.terms ?? []
      const terms = all.slice(0, MAX_TERMS)
      const omitted = all.length - terms.length + (asked?.omitted ?? 0)
      return {
        kind,
        runsWhen: holds ? 'holds' : 'fails',
        ...(earlyExit ? { earlyExit } : {}),
        ...(asked ? { join: asked.join } : {}),
        terms: terms.map(({ op, negated, left, right, range }) => ({
          op,
          ...(negated ? { negated } : {}),
          left: values.view(module, left),
          ...(right ? { right: values.view(module, right) } : {}),
          range
        })),
        ...(omitted > 0 ? { termsOmitted: omitted } : {}),
        range
      }
    }),
    ...rows.omitted
  }
}

function observedSide(
  name: SideName,
  found: FoundSide,
  values: NamedValues,
  callers: Callers | null
): ObservedSide {
  const { limit, delay, handling, order, value, cites, node } = found
  const { kept, omitted } = cut('citationsOmitted', citationsOf(name, cites), MAX_CITATIONS)
  return {
    site: siteAt(node),
    path: callers?.path ?? [],
    ...conditionsOf(found, values),
    ...(limit === undefined ? {} : { limit }),
    ...(delay ? { delay } : {}),
    ...(handling ? { handling } : {}),
    ...(order ? { order } : {}),
    ...(value ? { value: values.view(node.module, value) } : {}),
    citations: kept,
    ...omitted
  }
}

export function changeRecord(
  { found, id, materiality }: RankedChange,
  values: Record<SideName, NamedValues>,
  callers: Record<SideName, Callers | null>
): BehaviorChange {
  const { kind, basis, before, after, inferred } = found
  const side: SideName = after ? 'after' : 'before'
  // A step that moved keeps the capability of the function it came from.
  const { node } = (kind === 'step_moved' ? before : (after ?? before))!
  const near = callers[side]
  const candidates = cut('candidatesOmitted', found.candidates ?? [], MAX_CANDIDATES)
  const outcomes = cut('outcomesOmitted', found.outcomes, MAX_OUTCOMES)
  const unknowns = cut(
    'unknownsOmitted',
    [
      ...found.unknowns,
      ...(node.symbol !== null && near?.triggers.length === 0 && !near.cut
        ? [{ side, reason: 'callers_not_found' as const }]
        : []),
      ...(!near || near.cut ? [{ side, reason: 'callers_not_followed' as const }] : [])
    ],
    MAX_UNKNOWNS
  )
  return {
    id,
    kind,
    materiality,
    capability: siteAt(node),
    match: {
      basis,
      ...(found.candidates
        ? {
            candidates: candidates.kept.map(({ side: name, node: one }) => ({
              ...citation(name, {
                module: one.module,
                range: one.module.facts.symbols[one.symbol!]!.range,
                role: 'declaration'
              }),
              symbol: nameOf(one)
            })),
            ...candidates.omitted
          }
        : {})
    },
    triggers: near?.triggers ?? [],
    before: before && observedSide('before', before, values.before, callers.before),
    after: after && observedSide('after', after, values.after, callers.after),
    outcomes: outcomes.kept,
    ...outcomes.omitted,
    inferred,
    unknowns: unknowns.kept,
    ...unknowns.omitted,
    tests: near?.tests ?? [],
    ...(near?.testsOmitted ? { testsOmitted: near.testsOmitted } : {})
  }
}
