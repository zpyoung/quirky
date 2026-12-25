import { dependentTests } from './dependent-tests'
import { DownstreamEdges } from './downstream-edges'
import { FlowBudget } from './flow-budget'
import type { FlowInput, FlowResult, FlowStep } from './flow-contract'
import { entriesOf, type Entry } from './flow-start'
import { FlowWalk } from './flow-walk'
import { HandoffRoutes } from './handoff-routes'
import { IndexedModules } from './indexed-modules'
import { answerPinned, pageOf, type AnswerSource } from './pinned-answer'
import type { PinnedIndex } from './pinned-index'
import { PluginRoutes } from './plugin-routes'
import { UpstreamEdges } from './upstream-edges'

export const FLOW_OPERATIONS = ['trace_flow', 'change_impact'] as const
export type FlowOperation = (typeof FLOW_OPERATIONS)[number]

/** Leaves room for the rest of the answer in the 64 KiB a scoped request may return. */
const PAGE_BYTES = 40 * 1024
const MAX_SURFACES = 40
/** A trace is about what follows. This much of it goes to who starts it. */
const CALLER_DEPTH = 2
const CALLER_SHARE = 3

const NOTHING = {
  steps: [],
  total: 0,
  cursor: null,
  limits: [],
  omitted: { unvisited: 0, dynamicCalls: 0, surfaces: 0 },
  evidence: { declared: 'not_applicable', registered: 'not_applicable', callers: 'none' },
  surfaces: [],
  ownership: 'unavailable'
} as const satisfies Omit<FlowResult, 'status'>

type Answer = Omit<FlowResult, 'cursor' | 'generation'>

function evidenceOf(steps: readonly FlowStep[]): FlowResult['evidence'] {
  const entries = steps.filter(({ direction }) => direction === 'start')
  const starts = new Set(entries.map(({ id }) => id))
  const contract = entries.find(({ via }) => via)
  const cited = (role: string) =>
    entries.some(({ citations }) => citations.some((one) => one.role === role))
  // A manifest that lists a command, or a file that only imports a function, calls nothing.
  const callers = steps.filter(
    ({ parent, direction, kind, citations }) =>
      direction === 'upstream' &&
      parent !== null &&
      starts.has(parent) &&
      kind !== 'reference' &&
      citations.some(({ role }) => role === 'site')
  )
  const production = callers.filter(({ from }) => !from?.test)
  // What receives a callback may never call it.
  const proven = production.some(
    ({ kind, status }) => kind !== 'callback' && (status === 'resolved' || status === 'candidate')
  )
  const guessed = entries.some(
    ({ reason }) => reason === 'computed_name' || reason === 'dynamic_registration'
  )
  return {
    declared: !contract?.via?.transport.startsWith('plugin-')
      ? 'not_applicable'
      : cited('declaration') && !entries.every(({ reason }) => reason === 'incompatible_version')
        ? 'yes'
        : 'no',
    registered: !contract
      ? 'not_applicable'
      : guessed
        ? 'unproven'
        : cited('registration')
          ? 'yes'
          : 'no',
    callers: proven
      ? 'production'
      : production.length > 0
        ? 'unproven'
        : callers.length > 0
          ? 'tests_only'
          : 'none'
  }
}

/** How many distinct places on each surface the upstream steps name. */
function surfacesOf(steps: readonly FlowStep[]): FlowResult['surfaces'] {
  const places = new Map<string, { production: Set<string>; tests: Set<string> }>()
  for (const { direction, from } of steps) {
    if (direction !== 'upstream' || !from) {
      continue
    }
    const known = places.get(from.surface) ?? { production: new Set(), tests: new Set() }
    known[from.test ? 'tests' : 'production'].add(`${from.path}#${from.symbol ?? ''}`)
    places.set(from.surface, known)
  }
  return [...places]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([surface, { production, tests }]) => ({
      surface,
      production: production.size,
      tests: tests.size
    }))
}

/** The whole answer for one index. Who reads more of the same index passes its modules and budget. */
export async function walkFlow(
  operation: FlowOperation,
  { start, depth, nodes, relatedTests }: Omit<FlowInput, 'index' | 'requireCurrent' | 'cursor'>,
  record: PinnedIndex['record'],
  modules: IndexedModules,
  budget: FlowBudget
): Promise<Answer> {
  const handoffs = new HandoffRoutes(modules)
  const plugins = new PluginRoutes(modules, handoffs)
  const upstream = new UpstreamEdges(modules, handoffs, plugins)
  const downstream = new DownstreamEdges(modules, handoffs, plugins)
  const walk = new FlowWalk(budget, record.id)
  const traces = operation === 'trace_flow'
  const found = entriesOf(start, { modules, handoffs, plugins, upstream })
  // A handler that wasn't read looks like one that isn't there.
  const entries = budget.spent ? [] : found
  const kept: { entry: Entry; parent: string }[] = []
  for (const entry of entries) {
    if (walk.steps.length >= nodes) {
      budget.limits.add('nodes')
      break
    }
    const step = walk.add('start', entry.edge, { parent: null, depth: 0 })
    if (step) {
      kept.push({ entry, parent: step.id })
      if (traces && entry.edge.next) {
        walk.withEffects(step, downstream.effects(entry.edge.next))
      }
    }
  }
  await walk.run(
    kept.map(({ entry, parent }) => ({
      node: entry.edge.next,
      parent,
      edges: entry.upstream
    })),
    {
      direction: 'upstream',
      edges: (node) => upstream.to(node),
      depth: traces ? Math.min(CALLER_DEPTH, depth) : depth,
      brief: traces,
      nodes: traces ? Math.ceil(nodes / CALLER_SHARE) : nodes
    }
  )
  if (traces) {
    await walk.run(
      kept.flatMap(({ entry, parent }) => {
        const { next } = entry.edge
        return next ? [{ node: next, parent, edges: () => downstream.from(next) }] : []
      }),
      {
        direction: 'downstream',
        edges: (node) => downstream.from(node),
        effects: (node) => downstream.effects(node),
        depth,
        nodes
      }
    )
  }
  const tests =
    !traces && relatedTests ? await dependentTests(walk.steps, { modules, upstream, budget }) : null
  if (!record.coverage.complete) {
    budget.limits.add('index_coverage')
  }
  const { steps, unvisited } = walk
  const [entry] = steps
  const reason = entry
    ? (entry.reason ?? 'no_steps')
    : budget.spent
      ? 'limit_reached'
      : 'start_not_found'
  const limits = [...budget.limits].sort()
  const empty = steps.every(({ direction }) => direction === 'start')
  const surfaces = surfacesOf(steps)
  return {
    status: limits.length > 0 ? 'partial' : empty ? 'empty' : 'ok',
    ...(empty ? { reason } : {}),
    steps,
    total: steps.length,
    limits,
    omitted: {
      unvisited,
      dynamicCalls: downstream.dynamicCalls,
      surfaces: Math.max(0, surfaces.length - MAX_SURFACES)
    },
    evidence: evidenceOf(steps),
    surfaces: surfaces.slice(0, MAX_SURFACES),
    ...(tests ? { relatedTests: tests } : {}),
    ownership: 'unavailable'
  }
}

/** One page of an answer. Tools, plugins and native clients all get theirs here. */
export async function readFlow(
  operation: FlowOperation,
  projectKey: string,
  input: FlowInput,
  index: AnswerSource
): Promise<FlowResult> {
  const answered = await answerPinned(operation, projectKey, input, index, (found) => {
    const budget = new FlowBudget(index.budget)
    const modules = new IndexedModules(index.store, found.partition, budget)
    return walkFlow(operation, input, found.record, modules, budget)
  })
  if ('reason' in answered) {
    return { ...NOTHING, ...answered }
  }
  const { whole, generation, page, last } = answered
  const shown = pageOf(whole.steps, last, PAGE_BYTES)
  // A slower walk can end before the step this cursor continues from.
  return shown
    ? {
        ...whole,
        generation,
        steps: shown.rows,
        cursor: shown.last && `${page}.${shown.last}`
      }
    : { ...NOTHING, status: 'stale', reason: 'answer_changed', generation }
}
