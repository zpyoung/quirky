import { NamedValues } from '../behavior/named-values'
import { RetryPolicies } from '../behavior/retry-policy'
import { DownstreamEdges } from '../flow/downstream-edges'
import { FlowBudget } from '../flow/flow-budget'
import { entriesOf } from '../flow/flow-start'
import { HandoffRoutes } from '../flow/handoff-routes'
import { IndexedModules } from '../flow/indexed-modules'
import { answerPinned, pageOf, type AnswerSource } from '../flow/pinned-answer'
import type { PinnedIndex } from '../flow/pinned-index'
import { PluginRoutes } from '../flow/plugin-routes'
import { describe } from '../flow/flow-edge'
import { UpstreamEdges } from '../flow/upstream-edges'
import { CallNature } from './call-nature'
import { FailureAnalysis, type FoundFrame, type FoundUnknown } from './failure-analysis'
import {
  ANALYZER,
  category,
  type AffectedStep,
  type FailureInput,
  type FailureResult
} from './failure-contract'
import { FailureRecords } from './failure-records'
import { FailureTargets } from './failure-target'
import { FlowReach, type CallEdge } from './flow-reach'
import { RememberedSteps } from './remembered-steps'

/** Together they leave room for the envelope of the 64 KiB a scoped request may return. */
const HEADER_BYTES = 26 * 1024
const PAGE_BYTES = 54 * 1024
const MAX_FLOWS = 8
const MAX_FRAMES = 24
const MAX_UNKNOWNS = 24

const NO_STEPS = {
  stopped: 0,
  unreachable: 0,
  recovered: 0,
  independent: 0,
  affected: 0,
  unknown: 0
}
const NOTHING = {
  analyzer: ANALYZER,
  flows: [],
  frames: [],
  retries: [],
  risks: [],
  steps: [],
  total: 0,
  summary: NO_STEPS,
  cursor: null,
  unknowns: [],
  limits: [],
  omitted: {
    unvisited: 0,
    dynamicCalls: 0,
    otherBranches: 0,
    steps: 0,
    flows: 0,
    frames: 0,
    unknowns: 0
  },
  basis: 'static',
  replay: 'owner_decides'
} as const satisfies Omit<FailureResult, 'status' | 'fault' | 'generation'>

type Answer = Omit<FailureResult, 'cursor' | 'generation'>
type Header = Pick<FailureResult, 'frames' | 'retries' | 'risks'>

function openDispatch({ call, target, to }: CallEdge): FoundUnknown {
  const { module, at } = call
  const { range, label } = module.facts.calls[at]!
  return {
    reason: 'dispatch_not_resolved',
    name: label ?? target ?? to?.symbol ?? describe(module.target(module.links.calls[at]!.target)),
    cite: { module, range, role: 'step' }
  }
}

function distinct(unknowns: readonly FoundUnknown[]): FoundUnknown[] {
  const keyOf = ({ reason, cite }: FoundUnknown) =>
    [reason, cite?.module.path, ...(cite?.range ?? [])].join(' ')
  return [...new Map(unknowns.map((one) => [keyOf(one), one])).values()]
}

/** As many frames as the start of every page has room for, those nearest to the failure first. */
function headerOf(
  found: readonly FoundFrame[],
  records: FailureRecords
): Header & { kept: number } {
  const header: Header = { frames: [], retries: [], risks: [] }
  let size = 0
  let kept = 0
  for (const one of found.slice(0, MAX_FRAMES)) {
    const next = {
      frames: [records.frame(one)],
      retries: records.retries(one),
      risks: records.risks(one)
    }
    size += Buffer.byteLength(JSON.stringify(next))
    if (size > HEADER_BYTES && kept > 0) {
      break
    }
    header.frames.push(...next.frames)
    header.retries.push(...next.retries)
    header.risks.push(...next.risks)
    kept += 1
  }
  return { ...header, kept }
}

async function answer(
  { start, target, fault, depth, steps: limit }: FailureInput,
  { partition, record }: PinnedIndex,
  { store, budget: options }: AnswerSource
): Promise<Answer> {
  const budget = new FlowBudget(options)
  const modules = new IndexedModules(store, partition, budget)
  const handoffs = new HandoffRoutes(modules)
  const plugins = new PluginRoutes(modules, handoffs)
  const upstream = new UpstreamEdges(modules, handoffs, plugins)
  const downstream = new DownstreamEdges(modules, handoffs, plugins)
  const parts = { modules, handoffs, plugins, upstream }
  const reach = new FlowReach(downstream, upstream, budget)
  const entries = entriesOf(start, parts)
  await reach.follow(entries, depth)

  const values = new NamedValues(modules)
  const nature = new CallNature(modules)
  const reading = { steps: new RememberedSteps(values), values, nature }
  const policies = new RetryPolicies(modules, reading, budget)
  const question = { generationId: record.id, fault, depth }
  const analysis = new FailureAnalysis(reach, reading, policies, budget, question)
  const { sites, reason } = new FailureTargets(modules, parts, reach, nature).of(target)
  await analysis.follow(sites.slice(0, MAX_FLOWS))

  const records = new FailureRecords(values)
  const { kept, ...header } = headerOf(analysis.frames, records)
  const found = analysis.frames.slice(0, kept)
  const flows = found.filter(({ parent }) => parent === null)
  const all = [
    ...new Map(
      found.flatMap(({ id, steps }) =>
        steps.map((step) => {
          const row = records.step(id, step)
          return [row.id, row] as const
        })
      )
    ).values()
  ]
  const steps = all.slice(0, limit)
  const omittedFrames = analysis.frames.length - kept + analysis.unfollowed
  const cut =
    all.length > steps.length ||
    analysis.frames.length > kept ||
    sites.length > MAX_FLOWS ||
    analysis.effects.skipped > 0
  if (cut) {
    budget.limits.add('nodes')
  }
  const searched = [...budget.limits]
  if (!record.coverage.complete) {
    budget.limits.add('index_coverage')
  }
  const unknowns = distinct([
    ...(searched.length > 0 ? [{ reason: 'search_truncated' as const }] : []),
    ...analysis.unknowns,
    ...reach.open.map(openDispatch)
  ])
  const limits = [...budget.limits].sort()
  const count = (wanted: AffectedStep['category']) =>
    steps.filter((step) => step.category === wanted).length
  // A search that ended early can't say that something isn't there.
  const nothing =
    budget.spent && reason !== 'target_changed'
      ? 'limit_reached'
      : entries.some(({ edge }) => edge.next)
        ? reason
        : 'start_not_found'
  return {
    ...NOTHING,
    ...header,
    status: limits.length > 0 ? 'partial' : flows.length === 0 ? 'empty' : 'ok',
    ...(flows.length === 0 ? { reason: nothing ?? 'limit_reached' } : {}),
    fault,
    flows: flows.map((flow) => records.flow(flow, fault)),
    steps,
    total: steps.length,
    summary: {
      ...NO_STEPS,
      ...Object.fromEntries(category.options.map((one) => [one, count(one)]))
    },
    unknowns: unknowns.slice(0, MAX_UNKNOWNS).map((one) => records.unknown(one)),
    limits,
    omitted: {
      unvisited: reach.unvisited + analysis.effects.skipped,
      dynamicCalls: downstream.dynamicCalls,
      otherBranches: found.reduce((sum, { outcome }) => sum + outcome.otherBranches, 0),
      steps: all.length - steps.length,
      flows: Math.max(0, sites.length - MAX_FLOWS),
      frames: omittedFrames,
      unknowns: Math.max(0, unknowns.length - MAX_UNKNOWNS)
    }
  }
}

/** What could stop, go on or recover when a step fails. Nothing is run to find out. */
async function analyzed(projectKey: string, input: FailureInput, index: AnswerSource) {
  const { fault } = input
  const answered = await answerPinned(ANALYZER, projectKey, input, index, (found) =>
    answer(input, found, index)
  )
  if ('reason' in answered) {
    return { refused: { ...NOTHING, fault, ...answered } }
  }
  const { whole, generation } = answered
  return whole.reason === 'target_changed'
    ? {
        refused: { ...NOTHING, fault, status: 'stale' as const, reason: whole.reason, generation }
      }
    : answered
}

/** Every step at once, for a question of this plugin's own that no reply has to carry. */
export async function readWholeFailure(
  projectKey: string,
  input: FailureInput,
  index: AnswerSource
): Promise<FailureResult> {
  const found = await analyzed(projectKey, input, index)
  return 'refused' in found
    ? found.refused
    : { ...found.whole, generation: found.generation, cursor: null }
}

/** One page of the steps, with everything else in each. */
export async function readFailure(
  projectKey: string,
  input: FailureInput,
  index: AnswerSource
): Promise<FailureResult> {
  const found = await analyzed(projectKey, input, index)
  if ('refused' in found) {
    return found.refused
  }
  const { fault } = input
  const { whole, generation, page, last } = found
  const { steps, ...header } = whole
  const room = PAGE_BYTES - Buffer.byteLength(JSON.stringify(header))
  const shown = pageOf(steps, last, room)
  // A slower search can end before the step this cursor continues from.
  return shown
    ? { ...header, generation, steps: shown.rows, cursor: shown.last && `${page}.${shown.last}` }
    : { ...NOTHING, fault, status: 'stale', reason: 'answer_changed', generation }
}
