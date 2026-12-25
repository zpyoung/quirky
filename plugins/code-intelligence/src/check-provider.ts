import { behaviorInput } from './behavior/behavior-contract'
import { answerBehavior } from './behavior-provider'
import {
  PROPOSER,
  type CheckAnswer,
  type CheckInput,
  type RecordedRun,
  type RelatedChange
} from './check-proposal/check-contract'
import { proposedChecks } from './check-proposal/proposed-checks'
import { relatedTests } from './check-proposal/related-tests'
import { coverageOf, runsBeside } from './check-proposal/test-evidence'
import { failureInput, type FailureFrame, type FailureResult } from './failure/failure-contract'
import { answerFailure } from './failure-provider'
import { lookUp, type PinnedIndex } from './flow/pinned-index'
import { questionOf, type OpenIndex } from './flow-provider'
import type { IndexContext } from './refresh/index-context'
import { THIS_HOST } from './refresh/index-request'

const MAX_CHANGES = 8
const COMPARE_MS = 4000

type Functions = readonly FailureFrame['function'][]

/** Every page of one failure. A page only ends where a reply would get too large. */
async function wholeFailure(
  context: IndexContext,
  open: OpenIndex,
  { results: _results, ...question }: CheckInput
): Promise<FailureResult> {
  const input = failureInput.parse(question)
  const first = await answerFailure(context, open, input)
  const steps = [...first.steps]
  let { cursor } = first
  while (cursor !== null) {
    const next = await answerFailure(context, open, { ...input, cursor })
    if (next.status === 'stale' || next.status === 'unavailable') {
      return next
    }
    steps.push(...next.steps)
    cursor = next.cursor
  }
  return { ...first, steps, cursor: null }
}

/** What an indexed baseline of the same workspace had otherwise in these functions. */
async function changedSince(
  context: IndexContext,
  open: OpenIndex,
  projectKey: string,
  { record }: PinnedIndex,
  functions: Functions
): Promise<CheckAnswer['changed']> {
  const { source, within, id } = record
  const [baseline] =
    source.tree === 'base'
      ? []
      : open.store
          .generationsOf(THIS_HOST, projectKey)
          .filter(
            (one) =>
              one.source.tree === 'base' &&
              one.source.workspaceId === source.workspaceId &&
              one.within === within
          )
  if (!baseline || functions.length === 0) {
    return null
  }
  const compared = await answerBehavior(
    context,
    { ...open, budget: { elapsedMs: COMPARE_MS, ...open.budget } },
    behaviorInput.parse({
      before: { generationId: baseline.id },
      after: { generationId: id },
      paths: [...new Set(functions.map(({ path }) => path))],
      depth: 1
    })
  )
  if (!compared.before || compared.status === 'stale' || compared.status === 'unavailable') {
    return null
  }
  const places = new Set(functions.map(({ path, symbol }) => `${path}#${symbol ?? ''}`))
  const changes = compared.changes.flatMap((change): RelatedChange[] => {
    const { path, symbol } = change.capability
    const [cited] = change.after?.citations ?? []
    return places.has(`${path}#${symbol ?? ''}`)
      ? [
          {
            id: change.id,
            kind: change.kind,
            path,
            symbol,
            citation: cited
              ? { path: cited.path, range: cited.range, contentDigest: cited.contentDigest }
              : null
          }
        ]
      : []
  })
  const { id: before, source: from, complete } = compared.before
  return {
    baseline: { id: before, source: from, complete },
    changes: changes.slice(0, MAX_CHANGES)
  }
}

/** Runs that were approved and really sent something. */
async function recordedRuns(
  context: IndexContext,
  { observations }: OpenIndex,
  projectKey: string,
  { record }: PinnedIndex
): Promise<RecordedRun[]> {
  const known = await observations.status(context, projectKey, {})
  const runs: RecordedRun[] = []
  for (const run of known.status === 'ok' ? runsBeside(known.approvals, record.source) : []) {
    const { approvalId } = run
    const one = await observations.status(context, projectKey, { approvalId })
    if (one.status === 'ok' && one.approvals.some(({ summary }) => (summary?.held ?? 0) > 0)) {
      runs.push(run)
    }
  }
  return runs
}

/** Says what someone could check about one failure. It reads the index and starts nothing. */
export async function answerChecks(
  context: IndexContext,
  open: OpenIndex,
  input: CheckInput
): Promise<CheckAnswer> {
  const { projectKey, index } = questionOf(context, open)
  const failure = await wholeFailure(context, open, input)
  const { status, reason, generation, limits } = failure
  const nothing: CheckAnswer = {
    status,
    ...(reason === undefined ? {} : { reason }),
    proposer: PROPOSER,
    ...(generation ? { generation } : {}),
    proposals: [],
    omitted: 0,
    coverage: null,
    changed: null,
    limits,
    execution: 'owner_decides'
  }
  if (!generation || failure.flows.length === 0) {
    return nothing
  }
  const found = lookUp(open.store, projectKey, { generationId: generation.id })
  if (!found) {
    return { ...nothing, status: 'unavailable', reason: 'generation_unavailable' }
  }
  const functions = failure.frames.map((frame) => frame.function)
  const tests = await relatedTests(functions, found, open)
  const runs = await recordedRuns(context, open, projectKey, found)
  const changed = await changedSince(context, open, projectKey, found, functions)
  const coverage = coverageOf(tests, {
    results: input.results,
    runs,
    source: found.record.source,
    digestOfTest: (path) => open.store.module(found.partition, path)?.contentDigest ?? null
  })
  // A grant can end while tests and changes are looked up.
  await index.confirm(found.record.source.workspaceId)
  return { ...nothing, ...proposedChecks(failure), coverage, changed }
}
