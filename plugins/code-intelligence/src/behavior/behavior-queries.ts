import { FlowBudget, FlowCancelled } from '../flow/flow-budget'
import { GenerationGone, IndexedModules, type FlowNode } from '../flow/indexed-modules'
import { cursorDigest, pageOf, type AnswerSource } from '../flow/pinned-answer'
import {
  described,
  isOfThisAnalyzer,
  lookUp,
  outdated,
  stillPublished,
  type PinnedIndex
} from '../flow/pinned-index'
import type { IndexContext } from '../refresh/index-context'
import type { GenerationRecord } from '../store/index-generation'
import {
  COMPARER,
  type BehaviorChange,
  type BehaviorInput,
  type BehaviorResult,
  type Gap,
  type PinnedSource,
  type SideName
} from './behavior-contract'
import { CallerPaths, type Callers } from './caller-paths'
import { changeRecord, rankedChanges, type RankedChange } from './change-records'
import { FileComparison, type ComparedSides } from './compared-files'
import { behaviorChanges } from './source-changes'
import { withQuotes } from './source-quotes'
import { NamedValues } from './named-values'

/** Leaves room for quotes in the 64 KiB a scoped request may return. */
const PAGE_BYTES = 44 * 1024
const MAX_GAPS = 25
const SIDES = ['before', 'after'] as const satisfies readonly SideName[]

type BehaviorIndex = AnswerSource & { context: IndexContext }
type Records = Record<SideName, GenerationRecord>
type Comparison = Omit<BehaviorResult, 'cursor' | 'before' | 'after'>

const NOTHING = {
  comparer: COMPARER,
  changes: [],
  total: 0,
  cursor: null,
  limits: [],
  gaps: [],
  compared: { changedFiles: 0, sameCode: 0, testFiles: 0, functions: 0 },
  omitted: { high: 0, medium: 0, low: 0 },
  equivalence: 'not_established',
  checkOutcomes: 'unavailable'
} as const satisfies Omit<BehaviorResult, 'status' | 'before' | 'after'>

function pinned(record: GenerationRecord | undefined): PinnedSource | null {
  if (!record) {
    return null
  }
  const { contentDigest, extractorVersion, schemaVersion } = record
  return { ...described(record), contentDigest, extractorVersion, schemaVersion }
}

/** What an index says it left out. The counts name no file. */
function coverageGaps(side: SideName, { coverage }: GenerationRecord): Gap[] {
  const omitted = Object.entries(coverage.source.omitted).filter(([, count]) => count > 0)
  const { failed, partial } = coverage.modules
  const { unreadable } = coverage.configuration
  const reasons = [
    ...omitted,
    ...Object.entries({ failed, partial, unreadable }).filter(([, count]) => count > 0)
  ]
  return [
    ...(coverage.complete
      ? []
      : [
          {
            side,
            reason: 'index_incomplete' as const,
            count: reasons.reduce((total, [, count]) => total + count, 0),
            detail: reasons.map(([reason, count]) => `${reason}: ${count}`).join(', ')
          }
        ]),
    ...(coverage.unsupportedFiles > 0
      ? [{ side, reason: 'unsupported_files' as const, count: coverage.unsupportedFiles }]
      : [])
  ]
}

/** Why two indexes can't be compared at all. Neither is ever replaced by one that could be. */
export function mismatch({ before, after }: Records): { reason: string; gaps: Gap[] } | null {
  const outdatedSides = SIDES.filter((side) => !isOfThisAnalyzer({ before, after }[side]))
  if (outdatedSides.length > 0) {
    return {
      reason: 'extractor_outdated',
      gaps: outdatedSides.map((side) => ({ side, reason: 'extractor_outdated' }))
    }
  }
  return before.within === after.within
    ? null
    : { reason: 'scope_differs', gaps: [{ reason: 'scope_differs' }] }
}

function touches(
  paths: ReadonlySet<string>,
  { found: { before, after, candidates = [] } }: RankedChange
): boolean {
  return (
    [before, after].some(
      (side) =>
        side &&
        (paths.has(side.node.module.path) ||
          side.cites.some(({ module }) => paths.has(module.path)))
    ) || candidates.some(({ node }) => paths.has(node.module.path))
  )
}

/** Every change between two pinned indexes that `mismatch` has nothing against. Without a depth, no caller is followed. */
export async function compareIndexes(
  { paths, depth, changes: limit }: Pick<BehaviorInput, 'paths' | 'changes'> & { depth?: number },
  indexes: Record<SideName, PinnedIndex>,
  { store, budget: options }: Pick<BehaviorIndex, 'store' | 'budget'>
): Promise<Comparison> {
  const budget = new FlowBudget(options)
  const side = (index: PinnedIndex) => ({
    index,
    modules: new IndexedModules(store, index.partition, budget)
  })
  const sides: ComparedSides = { before: side(indexes.before), after: side(indexes.after) }
  const comparison = new FileComparison(store, sides, budget)
  const files = await comparison.files()
  const values = {
    before: new NamedValues(sides.before.modules),
    after: new NamedValues(sides.after.modules)
  }
  const { changes, gaps, functions } = await behaviorChanges(files.pairs, sides, values, budget)
  const chosen = paths && new Set(paths)
  const ranked = rankedChanges(changes).filter((change) => !chosen || touches(chosen, change))
  const callers = depth
    ? {
        before: new CallerPaths(sides.before.modules, budget, indexes.before.record.id, depth),
        after: new CallerPaths(sides.after.modules, budget, indexes.after.record.id, depth)
      }
    : null
  const records: BehaviorChange[] = []
  let notFollowed = 0
  for (const change of ranked.slice(0, limit)) {
    const { before, after } = change.found
    const follow = async (name: SideName, node: FlowNode | undefined): Promise<Callers | null> =>
      node && callers ? callers[name].of(node) : null
    const near = {
      before: await follow('before', before?.node),
      after: await follow('after', after?.node)
    }
    notFollowed += near.before?.cut || near.after?.cut ? 1 : 0
    records.push(changeRecord(change, values, near))
  }
  const missing = (paths ?? []).filter(
    (path) => !SIDES.some((name) => store.module(indexes[name].partition, path))
  )
  const all: Gap[] = [
    ...coverageGaps('before', indexes.before.record),
    ...coverageGaps('after', indexes.after.record),
    ...missing.map((path): Gap => ({ reason: 'file_not_captured', path })),
    ...[...files.gaps, ...gaps].filter(({ path }) => !chosen || !path || chosen.has(path)),
    ...(notFollowed > 0 ? [{ reason: 'callers_not_followed' as const, count: notFollowed }] : [])
  ]
  const left = ranked.slice(limit)
  const omitted = (materiality: BehaviorChange['materiality']) =>
    left.filter((one) => one.materiality === materiality).length
  const limits: BehaviorResult['limits'] = [
    ...budget.limits,
    ...(left.length > 0 ? ['changes' as const] : [])
  ].sort()
  // Files this index doesn't read are outside what it covers, as its own coverage says.
  const cut = limits.length > 0 || all.some(({ reason }) => reason !== 'unsupported_files')
  return {
    ...NOTHING,
    status: cut ? 'partial' : records.length === 0 ? 'empty' : 'ok',
    ...(records.length === 0 ? { reason: 'no_change_found' } : {}),
    changes: records,
    total: records.length,
    limits,
    gaps: all.slice(0, MAX_GAPS),
    ...(all.length > MAX_GAPS ? { gapsOmitted: all.length - MAX_GAPS } : {}),
    compared: { ...files.counts, functions },
    omitted: { high: omitted('high'), medium: omitted('medium'), low: omitted('low') }
  }
}

/** One page of a comparison of two pinned indexes. It never looks for a baseline of its own. */
export async function readBehavior(
  projectKey: string,
  input: BehaviorInput,
  index: BehaviorIndex
): Promise<BehaviorResult> {
  const { store } = index
  const before = lookUp(store, projectKey, input.before)
  const after = lookUp(store, projectKey, input.after)
  const sources = { before: pinned(before?.record), after: pinned(after?.record) }
  const without = (
    status: 'stale' | 'unavailable',
    reason: string,
    gaps: Gap[] = []
  ): BehaviorResult => ({ ...NOTHING, status, reason, ...sources, gaps })
  if (!before || !after) {
    const gaps = SIDES.flatMap((side): Gap[] =>
      sources[side]
        ? []
        : [
            {
              side,
              reason: 'generationId' in input[side] ? 'generation_unavailable' : 'not_indexed'
            }
          ]
    )
    return without('unavailable', before ? 'after_unavailable' : 'baseline_unavailable', gaps)
  }
  const records: Records = { before: before.record, after: after.record }
  const page = cursorDigest(
    ['compare_behavior', COMPARER, before.record.id, after.record.id],
    input
  )
  const [asked = page, last] = input.cursor?.split('.') ?? []
  if (asked !== page) {
    return without('stale', 'cursor_of_another_question')
  }
  const differing = mismatch(records)
  if (differing) {
    return without('unavailable', differing.reason, differing.gaps)
  }
  const old = input.requireCurrent ? await outdated(after, index.status) : null
  if (old) {
    return without(old.status, old.reason)
  }
  let whole: Comparison
  try {
    whole = await compareIndexes(input, { before, after }, index)
  } catch (error) {
    if (error instanceof GenerationGone) {
      return without('unavailable', 'generation_unavailable')
    }
    if (error instanceof FlowCancelled) {
      return without('unavailable', 'cancelled')
    }
    throw error
  }
  const { changes } = whole
  const header = Buffer.byteLength(JSON.stringify([sources, whole.gaps]))
  const found = pageOf(changes, last, PAGE_BYTES - header)
  // A slower comparison can end before the change this cursor continues from.
  if (!found) {
    return without('stale', 'answer_changed')
  }
  const shown = found.rows
  const quoted = input.quotes
    ? await withQuotes(index.context, records, shown)
    : { changes: shown, gaps: [] }
  // A grant can end, or a refresh can replace an index, while other commands run.
  for (const [side, read] of [
    ['before', before],
    ['after', after]
  ] as const) {
    await index.confirm(read.record.source.workspaceId)
    if (!stillPublished(store, read)) {
      return without('unavailable', 'generation_unavailable', [
        { side, reason: 'generation_unavailable' }
      ])
    }
  }
  return {
    ...whole,
    ...sources,
    ...(quoted.gaps.length > 0 ? { status: 'partial' } : {}),
    changes: quoted.changes,
    gaps: [...whole.gaps, ...quoted.gaps],
    cursor: found.last && `${page}.${found.last}`
  }
}
