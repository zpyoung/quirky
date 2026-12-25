import type { Operand, SourceRange } from '../extraction/module-facts'
import type { FlowNode, IndexedModule } from '../flow/indexed-modules'
import type {
  BehaviorChange,
  ChangeKind,
  Inference,
  ObservedSide,
  Outcome,
  SideCitation,
  SideName,
  Unknown
} from './behavior-contract'
import type { Basis } from './function-matching'
import type { Step, StepCondition } from './function-steps'

export type Cited = { module: IndexedModule; range: SourceRange; role: SideCitation['role'] }

/** One source's part in a change, before callers are followed and rows are cut to size. */
export type FoundSide = Pick<ObservedSide, 'limit' | 'delay' | 'handling' | 'order'> & {
  node: FlowNode
  conditions: { module: IndexedModule; condition: StepCondition }[]
  value?: Operand
  cites: Cited[]
}

export type FoundChange = {
  kind: ChangeKind
  basis: BehaviorChange['match']['basis']
  candidates?: { side: SideName; node: FlowNode }[]
  before: FoundSide | null
  after: FoundSide | null
  outcomes: Outcome[]
  /** Whether a step in it reaches a package, a global, another process or outer state. */
  outside: boolean
  inferred: Inference[]
  unknowns: Unknown[]
}

export function siteOfStep(module: IndexedModule, { range }: Step) {
  return { path: module.path, range }
}

/** What the analyzer can't see behind a call: who answers it, or whether a callback ever runs. */
export function unknownsOf(
  side: SideName,
  module: IndexedModule,
  steps: readonly Step[]
): Unknown[] {
  return steps.flatMap(({ kind, at, name, range }): Unknown[] => {
    if (kind !== 'call') {
      return []
    }
    const { target } = module.links.calls[at]!
    const { callbacks } = module.facts.calls[at]!
    const { to } = module.target(target)
    const row = { side, name, path: module.path, range }
    const reason =
      to === 'dynamic'
        ? ('dynamic_call' as const)
        : to === 'ambiguous'
          ? ('ambiguous_call' as const)
          : to === 'unresolved'
            ? ('unresolved_call' as const)
            : null
    return [
      ...(reason ? [{ ...row, reason }] : []),
      ...(reason && callbacks.length > 0
        ? [{ ...row, reason: 'callback_may_not_run' as const }]
        : [])
    ]
  })
}

export function basisUnknowns(basis: Basis): Unknown[] {
  return basis === 'similar' ? [{ side: 'after', reason: 'matched_by_similarity' }] : []
}

/** The other source has no such step, so its part of the change is the function itself. */
export function declared(side: FoundSide, node: FlowNode): FoundSide {
  return { ...side, cites: [citeOf(node)] }
}

/** Code that runs when a module loads has no declaration, so its file stands for it. */
export function citeOf({ module, symbol }: FlowNode): Cited {
  const range: SourceRange = symbol === null ? [1, 0, 1, 0] : module.facts.symbols[symbol]!.range
  return { module, range, role: 'declaration' }
}
