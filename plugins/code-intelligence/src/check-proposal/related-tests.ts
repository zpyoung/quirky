import { CallerPaths } from '../behavior/caller-paths'
import type { FailureFrame } from '../failure/failure-contract'
import { FlowBudget, type FlowBudgetOptions } from '../flow/flow-budget'
import { IndexedModules } from '../flow/indexed-modules'
import type { PinnedIndex } from '../flow/pinned-index'
import type { IndexStore } from '../store/index-store'
import type { RelatedTest } from './check-contract'

const MAX_TESTS = 12
/** Callers followed from each function up to its tests. */
const DEPTH = 4
/** The analysis before it already had its time, and the panel is waiting. */
const ELAPSED_MS = 4000

/** Tests whose source leads to one of these functions. Their names are only known as digests. */
export async function relatedTests(
  functions: readonly FailureFrame['function'][],
  { partition, record }: PinnedIndex,
  { store, budget: options }: { store: IndexStore; budget?: FlowBudgetOptions }
): Promise<{ tests: RelatedTest[]; omitted: number; cut: boolean }> {
  const budget = new FlowBudget({ elapsedMs: ELAPSED_MS, ...options })
  const modules = new IndexedModules(store, partition, budget)
  const callers = new CallerPaths(modules, budget, record.id, DEPTH)
  const tests = new Map<string, RelatedTest>()
  let omitted = 0
  let cut = !record.coverage.complete
  for (const { path, symbol } of functions) {
    const module = modules.at(path)
    const at = symbol === null ? null : (module?.symbol(symbol) ?? null)
    if (!module || (symbol !== null && at === null)) {
      cut = true
      continue
    }
    const found = await callers.of({ module, symbol: at })
    for (const one of found.tests) {
      tests.set(one.id, { path: one.path, symbol: one.symbol })
    }
    // Functions of one flow share callers, so adding these up would count a test twice.
    omitted = Math.max(omitted, found.testsOmitted)
    cut ||= found.cut
  }
  return {
    tests: [...tests.values()].slice(0, MAX_TESTS),
    omitted: omitted + Math.max(0, tests.size - MAX_TESTS),
    cut: cut || budget.limits.size > 0
  }
}
