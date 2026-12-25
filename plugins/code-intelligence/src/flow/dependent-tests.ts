import type { FlowBudget } from './flow-budget'
import type { FlowResult, FlowStep } from './flow-contract'
import type { FlowNode, IndexedModule, IndexedModules } from './indexed-modules'
import type { UpstreamEdges } from './upstream-edges'

const MAX_TESTS = 40

type RelatedTests = NonNullable<FlowResult['relatedTests']>

function* exportedNodes(module: IndexedModule): Generator<FlowNode> {
  for (const at of module.links.exports) {
    const target = module.target(at)
    const symbol =
      target.to === 'symbol' && target.path === module.path ? module.symbol(target.symbol) : null
    if (symbol !== null) {
      yield { module, symbol }
    }
  }
}

/**
 * The tests that use a file whose only tie to the change is an import, such as one that implements a
 * changed interface. The walk stops at such a file, because no fact says which of its functions use
 * the name. So these are likely, never certain, and the steps already name every other test.
 */
export async function dependentTests(
  steps: readonly FlowStep[],
  {
    modules,
    upstream,
    budget
  }: {
    modules: IndexedModules
    upstream: UpstreamEdges
    budget: FlowBudget
  }
): Promise<RelatedTests> {
  const known = new Set(steps.flatMap(({ from }) => (from?.test ? [from.path] : [])))
  const dependents = new Set(
    steps.flatMap(({ kind, from }) =>
      kind === 'reference' && from && !from.test ? [from.path] : []
    )
  )
  const items: RelatedTests['items'] = []
  let omitted = 0
  for (const path of dependents) {
    const module = modules.at(path)
    for (const node of module ? exportedNodes(module) : []) {
      for (const { from, citations } of upstream.to(node)) {
        await budget.breathe()
        if (budget.spent) {
          return { items, omitted }
        }
        if (!from?.test || known.has(from.path)) {
          continue
        }
        known.add(from.path)
        if (items.length < MAX_TESTS) {
          items.push({
            from,
            uses: path,
            status: 'candidate',
            reason: 'tests_dependent_file',
            citations
          })
        } else {
          omitted += 1
        }
      }
    }
  }
  return { items, omitted }
}
