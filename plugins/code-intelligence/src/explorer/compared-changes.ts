import { z } from 'zod'
import {
  behaviorInput,
  type BehaviorChange,
  type BehaviorResult,
  type Gap,
  type ObservedSide,
  type OperandView,
  type SideName
} from '../behavior/behavior-contract'
import { conditionCode, operandCode } from '../behavior/condition-code'
import { answerBehavior } from '../behavior-provider'
import { digestSchema } from '../content-digest'
import { THIS_HOST } from '../refresh/index-request'
import { isOfWholeFunction, placesOfChange } from '../verification/changed-links'
import { explorerCommand, projectKey, unavailable } from './explorer-scope'
import { storedContext } from './review-context'

const NOT_COMPARED: ReadonlySet<Gap['reason']> = new Set([
  'files_not_compared',
  'file_not_captured',
  'manifest_not_compared',
  'not_parsed'
])
const VERSION_GONE: ReadonlySet<string> = new Set([
  'baseline_unavailable',
  'after_unavailable',
  'generation_unavailable'
])

type Generations = Record<SideName, string>

function valueOf(value: OperandView): string {
  // A constant can keep its name while its number changes.
  return value.is === 'number' && value.label
    ? `${value.label} = ${value.value}`
    : operandCode(value)
}

/** What one version says, with citations that name the index they were read from. */
function sideOf(side: ObservedSide | null, generationId: string) {
  if (!side) {
    return null
  }
  const { limit, delay, handling, order, value, conditions, conditionsOmitted, citations } = side
  return {
    limit,
    delay,
    handling,
    order,
    value: value && valueOf(value),
    conditions: [...conditions.map(conditionCode), ...(conditionsOmitted ? ['…'] : [])],
    citations: citations.map(({ path, contentDigest, range }) => ({
      path,
      contentDigest,
      range,
      generationId
    }))
  }
}

function changeOf(change: BehaviorChange, { before, after }: Generations) {
  const { id, kind, materiality, capability, outcomes, inferred, unknowns, tests } = change
  const { path, symbol } = capability
  const [, ...others] = placesOfChange(change)
  return {
    id,
    kind,
    materiality,
    path,
    symbol,
    /** The other places it can stand for, as `trace_requirements` takes them. */
    was: others.map((one) => ({ path: one.path, ...(one.symbol ? { symbol: one.symbol } : {}) })),
    whole: isOfWholeFunction(change),
    /** Where to go on in the later version. Null when that one no longer has this code. */
    start: change.after && symbol !== null ? { path, symbol } : null,
    before: sideOf(change.before, before),
    after: sideOf(change.after, after),
    outcomes: outcomes.map(({ name, change: outcome }) => ({ name, change: outcome })),
    outcomesOmitted: change.outcomesOmitted ?? 0,
    risks: inferred.map(({ claim }) => claim),
    unknowns: unknowns.map(({ side, reason, name = null }) => ({ side, reason, name })),
    unknownsOmitted: change.unknownsOmitted ?? 0,
    tests: tests.length + (change.testsOmitted ?? 0)
  }
}

/** When two saved captures were made. Pinned versions are exact, so their time says nothing. */
function capturedAt({ before, after }: BehaviorResult, times: Record<SideName, number>) {
  return before?.source.tree === 'working' && after?.source.tree === 'working' ? times : null
}

/**
 * One page of how the two versions behind a context behave differently. The host built both indexes
 * when it compared them, so this names no version of its own and builds none.
 */
export const readChanges = explorerCommand(
  z.strictObject({ projectKey, contextId: digestSchema, cursor: behaviorInput.shape.cursor }),
  async ({ context, input, index, budget }) => {
    const { store } = index
    const stored = storedContext(store, input.projectKey, input.contextId)
    if (!stored?.before) {
      return unavailable('context_unavailable')
    }
    const { before, index: after, paths } = stored
    const { cursor } = input
    const result = await answerBehavior(
      context,
      { ...index, budget },
      behaviorInput.parse({ before, after, paths, cursor })
    )
    const { status, reason = 'context_unavailable' } = result
    if (status === 'stale') {
      return { status, reason }
    }
    if (status === 'unavailable' || !result.before || !result.after) {
      return unavailable(VERSION_GONE.has(reason) ? 'context_unavailable' : reason)
    }
    const generations = { before: result.before.id, after: result.after.id }
    const publishedAt = (side: SideName): number =>
      store.generation(THIS_HOST, input.projectKey, generations[side])?.record.publishedAt ?? 0
    const { high, medium, low } = result.omitted
    return {
      status: 'ok',
      changes: result.changes.map((change) => changeOf(change, generations)),
      total: result.total + high + medium + low,
      omitted: high + medium + low,
      notCompared: result.gaps
        .filter((gap) => NOT_COMPARED.has(gap.reason))
        .reduce((total, { count = 1 }) => total + count, 0),
      // Files that no index reads are outside what is compared, so they make nothing partial.
      partial:
        result.gaps.some((gap) => gap.reason !== 'unsupported_files') ||
        result.limits.some((limit) => limit !== 'changes'),
      capturedAt: capturedAt(result, {
        before: publishedAt('before'),
        after: publishedAt('after')
      }),
      cursor: result.cursor
    }
  }
)
