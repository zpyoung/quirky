import type { FlowBudget } from '../flow/flow-budget'
import type { FlowNode } from '../flow/indexed-modules'
import type { Gap, SideName } from './behavior-contract'
import type { ComparedSides } from './compared-files'
import type { FoundChange } from './found-change'
import { functionChanges } from './function-changes'
import { FunctionDiff } from './function-diff'
import {
  FunctionMatching,
  byPathName,
  type FunctionPair,
  type ModulePair
} from './function-matching'
import { FunctionSteps } from './function-steps'
import type { NamedValues } from './named-values'
import { retryChanges } from './retry-changes'
import { RetryPolicies, type RetryPolicy } from './retry-policy'
import { unexplainedCode } from './unexplained-code'

/** Code that runs when a module loads or a class sets its fields is compared like a function of its own. */
function outsideFunctions(pairs: readonly ModulePair[]): FunctionPair[] {
  return pairs.flatMap(({ before, after }): FunctionPair[] => {
    if (!before || !after) {
      return []
    }
    const basis = before.path === after.path ? 'name' : 'same_code'
    const classes = before.facts.symbols.flatMap(({ kind, name }, symbol): FunctionPair[] => {
      const twin = kind === 'class' ? after.symbol(name) : null
      return twin !== null && after.facts.symbols[twin]!.kind === 'class'
        ? [{ before: { module: before, symbol }, after: { module: after, symbol: twin }, basis }]
        : []
    })
    return [
      { before: { module: before, symbol: null }, after: { module: after, symbol: null }, basis },
      ...classes
    ]
  })
}

/** Files only one source has, for the code that runs when they load. */
function loneModules(pairs: readonly ModulePair[], side: SideName): FlowNode[] {
  return pairs.flatMap(({ before, after }) => {
    const module = before && after ? null : { before, after }[side]
    return module ? [{ module, symbol: null }] : []
  })
}

/** Drops what a retry change already says about the condition or the constant behind it. */
function withoutRepeats(
  changes: readonly FoundChange[],
  retries: readonly FoundChange[]
): FoundChange[] {
  const placeOf = ({ before, after }: FoundChange) =>
    [before, after].flatMap((side) =>
      (side?.cites ?? []).flatMap(({ module, role, range }) =>
        role === 'condition' || role === 'value' ? [[module.path, ...range].join(' ')] : []
      )
    )
  const said = new Set(retries.flatMap(placeOf))
  return changes.filter((change) => {
    const places = placeOf(change)
    return (
      change.kind !== 'limit_changed' ||
      places.length === 0 ||
      !places.every((one) => said.has(one))
    )
  })
}

/** Everything that differs in what two sources do, file pair by file pair. */
export async function behaviorChanges(
  modules: readonly ModulePair[],
  sides: ComparedSides,
  values: Record<SideName, NamedValues>,
  budget: FlowBudget
): Promise<{ changes: FoundChange[]; gaps: Gap[]; functions: number }> {
  const steps = {
    before: new FunctionSteps(values.before),
    after: new FunctionSteps(values.after)
  }
  const matches = new FunctionMatching(steps.before, steps.after).match(modules)
  const pairs = [...outsideFunctions(modules), ...matches.pairs]
  const lone = { before: byPathName(matches.removed), after: byPathName(matches.added) }
  const readers = {
    before: { values: values.before, steps: steps.before },
    after: { values: values.after, steps: steps.after }
  }
  const gaps: Gap[] = []
  const compared: FunctionPair[] = []
  const changes: FoundChange[] = []
  for (const pair of pairs) {
    await budget.breathe()
    if (budget.spent) {
      break
    }
    const found = new FunctionDiff(pair, readers, matches.translate, lone).changes()
    if (found) {
      changes.push(...found)
    } else {
      gaps.push({ reason: 'too_many_steps', path: pair.after.module.path })
    }
    compared.push(pair)
  }
  const policies: Record<SideName, RetryPolicy[]> = { before: [], after: [] }
  for (const side of ['before', 'after'] as const) {
    const finder = new RetryPolicies(sides[side].modules, readers[side], budget)
    for (const pair of modules) {
      await budget.breathe()
      const module = pair[side]
      if (module && !budget.spent) {
        policies[side].push(...finder.in(module))
      }
    }
  }
  // A timer that wasn't looked at in one source would look new or gone in the other.
  const retries = budget.spent ? [] : retryChanges(policies.before, policies.after, matches.pairs)
  const all = [
    ...retries,
    ...withoutRepeats(changes, retries),
    ...functionChanges(
      {
        ...matches,
        pairs,
        removed: [...matches.removed, ...loneModules(modules, 'before')],
        added: [...matches.added, ...loneModules(modules, 'after')]
      },
      steps
    )
  ]
  if (compared.length < pairs.length) {
    const left = new Set(pairs.slice(compared.length).map(({ after }) => after.module))
    gaps.push({ reason: 'files_not_compared', count: left.size })
  }
  const located = [...all, ...unexplainedCode(compared, all)]
  const known = new Set(
    located.flatMap(({ before, after }) => [before?.node.module, after?.node.module])
  )
  for (const { before, after } of modules) {
    // Functions can change places, for example. No change says so, and that isn't the same as none.
    const differ = before && after && before.facts.code !== after.facts.code
    if (differ && !known.has(before) && !known.has(after)) {
      gaps.push({ reason: 'change_not_located', path: after.path })
    }
  }
  return {
    changes: located,
    gaps,
    functions: pairs.length
  }
}
