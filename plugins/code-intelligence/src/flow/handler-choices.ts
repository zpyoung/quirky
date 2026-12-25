import type { GenerationRecord } from '../store/index-generation'
import type { IndexStore } from '../store/index-store'
import { FlowBudget, type FlowBudgetOptions } from './flow-budget'
import type { Citation, FlowInput, FlowLimit, FlowSite, StepStatus } from './flow-contract'
import { entriesOf } from './flow-start'
import { HandoffRoutes } from './handoff-routes'
import { IndexedModules } from './indexed-modules'
import { PluginRoutes } from './plugin-routes'
import { UpstreamEdges } from './upstream-edges'

const MAX_HANDLERS = 50

/** One place that answers a contract. Without a site, `reason` says what the index doesn't know. */
export type HandlerChoice = {
  site: FlowSite | null
  status: StepStatus
  reason?: string
  citations: Citation[]
}

/** Where a question can start, found without following anything from there. */
export function handlersOf(
  start: FlowInput['start'],
  { partition, record }: { partition: number; record: GenerationRecord },
  { store, budget: options }: { store: IndexStore; budget?: FlowBudgetOptions }
): { handlers: HandlerChoice[]; limits: FlowLimit[] } {
  const budget = new FlowBudget(options)
  const modules = new IndexedModules(store, partition, budget)
  const handoffs = new HandoffRoutes(modules)
  const plugins = new PluginRoutes(modules, handoffs)
  const upstream = new UpstreamEdges(modules, handoffs, plugins)
  const entries = entriesOf(start, { modules, handoffs, plugins, upstream })
  const handlers = new Map<string, HandlerChoice>()
  for (const { edge } of entries) {
    const { status, reason, citations } = edge
    const site = edge.next ? edge.next.module.site(edge.next.symbol) : null
    // Two places without a known function are still two places.
    const key = JSON.stringify(site ?? citations)
    const known = handlers.get(key)
    if (known) {
      known.citations.push(...citations)
    } else {
      handlers.set(key, {
        site,
        status,
        ...(reason === undefined ? {} : { reason }),
        citations: [...citations]
      })
    }
  }
  if (handlers.size > MAX_HANDLERS) {
    budget.limits.add('matches')
  }
  if (!record.coverage.complete) {
    budget.limits.add('index_coverage')
  }
  return {
    handlers: [...handlers.values()].slice(0, MAX_HANDLERS),
    limits: [...budget.limits].sort()
  }
}
