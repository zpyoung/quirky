import {
  behaviorInput,
  type BehaviorChange,
  type BehaviorResult
} from './behavior/behavior-contract'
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
import { failureInput, type FailureFrame } from './failure/failure-contract'
import { readWholeFailure } from './failure/failure-queries'
import { lookUp, type PinnedIndex } from './flow/pinned-index'
import { questionOf, type OpenIndex } from './flow-provider'
import type { IndexContext } from './refresh/index-context'
import { THIS_HOST } from './refresh/index-request'

const MAX_CHANGES = 8
const COMPARE_MS = 4000

type Functions = readonly FailureFrame['function'][]

/** The version that the caller already compares the index with, and the only files it compares. */
export type ComparedWith = { generationId: string; paths?: readonly string[] | undefined }

/** The base index of the same workspace, which nobody has to choose. */
function baselineOf(
  { store }: OpenIndex,
  projectKey: string,
  { source, within }: PinnedIndex['record']
): ComparedWith | null {
  const baseline =
    source.tree === 'base'
      ? undefined
      : store
          .generationsOf(THIS_HOST, projectKey)
          .find(
            (one) =>
              one.source.tree === 'base' &&
              one.source.workspaceId === source.workspaceId &&
              one.within === within
          )
  return baseline ? { generationId: baseline.id } : null
}

/** What an earlier version had otherwise in these functions. */
async function changedSince(
  context: IndexContext,
  open: OpenIndex,
  { generationId, paths }: ComparedWith,
  { record }: PinnedIndex,
  functions: Functions
): Promise<CheckAnswer['changed']> {
  const compares = [...new Set(functions.map(({ path }) => path))].filter(
    (path) => paths?.includes(path) ?? true
  )
  if (compares.length === 0) {
    return null
  }
  const found: BehaviorChange[] = []
  let compared: BehaviorResult
  let cursor: string | null = null
  // What is left out is counted, so every page is read. A comparison has 60 changes at most.
  do {
    compared = await answerBehavior(
      context,
      { ...open, budget: { elapsedMs: COMPARE_MS, ...open.budget } },
      behaviorInput.parse({
        before: { generationId },
        after: { generationId: record.id },
        paths: compares,
        depth: 1,
        ...(cursor === null ? {} : { cursor })
      })
    )
    if (!compared.before || compared.status === 'stale' || compared.status === 'unavailable') {
      return null
    }
    found.push(...compared.changes)
    ;({ cursor } = compared)
  } while (cursor !== null)
  const places = new Set(functions.map(({ path, symbol }) => `${path}#${symbol ?? ''}`))
  const changes = found.flatMap((change): RelatedChange[] => {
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
    changes: changes.slice(0, MAX_CHANGES),
    omitted: Math.max(0, changes.length - MAX_CHANGES),
    partial: compared.limits.length > 0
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
  { results, ...question }: CheckInput,
  comparedWith: ComparedWith | null = null
): Promise<CheckAnswer> {
  const { projectKey, index } = questionOf(context, open)
  const failure = await readWholeFailure(projectKey, failureInput.parse(question), index)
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
  const before = comparedWith ?? baselineOf(open, projectKey, found.record)
  const changed = before && (await changedSince(context, open, before, found, functions))
  const coverage = coverageOf(tests, {
    results,
    runs,
    source: found.record.source,
    digestOfTest: (path) => open.store.module(found.partition, path)?.contentDigest ?? null
  })
  // A grant can end while tests and changes are looked up.
  await index.confirm(found.record.source.workspaceId)
  return { ...nothing, ...proposedChecks(failure), coverage, changed }
}
