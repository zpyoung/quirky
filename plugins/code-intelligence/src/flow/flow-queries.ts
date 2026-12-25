import { digestOf } from '../content-digest'
import type { IndexStatus } from '../refresh/refresh-sessions'
import { THIS_HOST, partitionKey, type IndexRequest } from '../refresh/index-request'
import type { GenerationRecord } from '../store/index-generation'
import type { IndexStore } from '../store/index-store'
import { DownstreamEdges } from './downstream-edges'
import { FlowBudget, FlowCancelled, type FlowBudgetOptions } from './flow-budget'
import type { FlowInput, FlowResult, FlowStep } from './flow-contract'
import { entriesOf, type Entry } from './flow-start'
import { FlowWalk } from './flow-walk'
import { HandoffRoutes } from './handoff-routes'
import { GenerationGone, IndexedModules } from './indexed-modules'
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

type FlowIndex = {
  store: IndexStore
  /** Compares an index with the workspace, for a caller that asks for a current one. */
  status: (request: IndexRequest) => Promise<IndexStatus>
  /** Refuses when a grant ended while the answer was put together. */
  confirm: (workspaceId: string) => Promise<void>
  budget?: FlowBudgetOptions
}
type Found = NonNullable<ReturnType<IndexStore['generation']>>
type Answer = Omit<FlowResult, 'cursor' | 'generation'>

function without(status: 'stale' | 'unavailable', reason: string): FlowResult {
  return { status, reason, ...NOTHING }
}

function described({ id, source, coverage }: GenerationRecord): FlowResult['generation'] {
  return { id, source, complete: coverage.complete }
}

function lookUp(store: IndexStore, projectKey: string, index: FlowInput['index']): Found | null {
  if ('generationId' in index) {
    return store.generation(THIS_HOST, projectKey, index.generationId)
  }
  const { workspaceId, tree, base, within } = index
  return store.published(
    partitionKey({ projectKey, workspaceId, tree, base, within, overlays: [] })
  )
}

/** The request that would build an index again. Unsaved buffers are gone, so theirs is never current. */
export function requestOf(projectKey: string, { source, within }: GenerationRecord): IndexRequest {
  const { workspaceId, tree, baseCommit } = source
  return {
    projectKey,
    workspaceId,
    tree,
    ...(tree === 'base' && baseCommit ? { base: baseCommit } : {}),
    ...(within === null ? {} : { within }),
    overlays: []
  }
}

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

async function answer(
  operation: FlowOperation,
  { start, depth, nodes }: FlowInput,
  { partition, record }: Found,
  { store, budget: options }: FlowIndex
): Promise<Answer> {
  const budget = new FlowBudget(options)
  const modules = new IndexedModules(store, partition, budget)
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
    ownership: 'unavailable'
  }
}

/** One page of an answer. Tools, plugins and native clients all get theirs here. */
export async function readFlow(
  operation: FlowOperation,
  projectKey: string,
  input: FlowInput,
  index: FlowIndex
): Promise<FlowResult> {
  const { cursor, ...query } = input
  const { store } = index
  const found = lookUp(store, projectKey, input.index)
  if (!found) {
    return without(
      'unavailable',
      'generationId' in input.index ? 'generation_unavailable' : 'not_indexed'
    )
  }
  const { record } = found
  const generation = described(record)
  const page = digestOf([operation, record.id, query])
  const [asked = page, last] = cursor?.split('.') ?? []
  if (asked !== page) {
    return { ...without('stale', 'cursor_of_another_question'), generation }
  }
  if (input.requireCurrent) {
    const now = await index.status(requestOf(projectKey, record))
    if (now.status === 'unavailable' || now.status === 'cancelled') {
      const reason = now.status === 'cancelled' ? 'cancelled' : now.reason
      return { ...without('unavailable', reason), generation }
    }
    if (now.status !== 'current' || now.generation.id !== record.id) {
      return { ...without('stale', 'workspace_changed'), generation }
    }
  }
  let whole: Answer
  try {
    whole = await answer(operation, input, found, index)
  } catch (error) {
    if (error instanceof GenerationGone) {
      return without('unavailable', 'generation_unavailable')
    }
    if (error instanceof FlowCancelled) {
      return without('unavailable', 'cancelled')
    }
    throw error
  }
  // A grant can end, or a refresh can replace the index, while the walk lets other commands run.
  await index.confirm(record.source.workspaceId)
  if (store.generation(THIS_HOST, projectKey, record.id)?.partition !== found.partition) {
    return without('unavailable', 'generation_unavailable')
  }
  const { steps } = whole
  const from = last === undefined ? 0 : steps.findIndex(({ id }) => id === last) + 1
  // A slower walk can end before the step this cursor continues from.
  if (last !== undefined && from === 0) {
    return { ...without('stale', 'answer_changed'), generation }
  }
  let end = from
  for (let size = 0; end < steps.length; end += 1) {
    size += Buffer.byteLength(JSON.stringify(steps[end]))
    if (size > PAGE_BYTES && end > from) {
      break
    }
  }
  return {
    ...whole,
    generation,
    steps: steps.slice(from, end),
    cursor: end < steps.length ? `${page}.${steps[end - 1]!.id}` : null
  }
}
