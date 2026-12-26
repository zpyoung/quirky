import { canonicalAgentSessionDigest } from '../../shared/agent-session-mutation-envelope'
import type { VersionComparison } from '../../shared/fork-loops/adaptive-version-comparison'
import type { LoopVersionComparisonView } from '../../shared/fork-loops/loop-rubric-judgment'
import { assessRubric } from '../../shared/fork-loops/rubric-assessment'
import { resolvePairwise, type PairwiseResult } from '../../shared/fork-loops/rubric-pairwise'
import type { LoopDatabase } from './loop-database'
import { rubricAssessorBinary } from '../../shared/fork-loops/loop-judge-support'
import {
  collectRubricArtifacts,
  rubricPromptText,
  type CollectedRubricArtifact
} from './loop-rubric-artifacts'
import type { LoopRubricMeasurement, LoopRubricMeasurementArgs } from './loop-rubric-assessor'
import { judgmentDraft } from './loop-rubric-judgment-draft'
import {
  buildPairwisePrompt,
  PairwiseReplySchema,
  parsePairwiseReply,
  type PairwiseReply
} from './loop-rubric-prompt'
import { askRecorded, sampleRubric, type RubricCallContext } from './loop-rubric-sampling'
import {
  rubricBinding,
  type RubricMeasurementKey,
  type StoredRubricCall
} from './loop-rubric-store'
import {
  checkReports,
  requirementsOf,
  treeOfInput,
  type JudgedVersion
} from './loop-rubric-subject'
import { isTreeKept } from './loop-rubric-tree-file'

export type LoopRubricComparisonArgs = LoopRubricMeasurementArgs & { compare: VersionComparison }

type Version = { key: RubricMeasurementKey; artifacts: CollectedRubricArtifact[] }
type Order = 'pairwise-forward' | 'pairwise-reversed'

const NO_REPLY: PairwiseReply = { preferences: {}, citations: {} }

function unknown(reason: string): LoopRubricMeasurement {
  return { value: { kind: 'unknown', reason }, feedback: null, judgmentId: null }
}

function comparisonView(
  { rubric, compare }: LoopRubricComparisonArgs,
  incumbentOutcome: LoopVersionComparisonView['incumbentOutcome'],
  { result, reason, criteria }: PairwiseResult,
  replies: Record<Order, PairwiseReply> | null
): LoopVersionComparisonView {
  const names = new Map(rubric.rubric.criteria.map(({ id, name }) => [id, name]))
  return {
    incumbent: compare.incumbent.iteration,
    incumbentOutcome,
    result,
    reason,
    criteria: replies
      ? criteria.map((criterion) => {
          const newerFirst = replies['pairwise-forward'].citations[criterion.id]
          const olderFirst = replies['pairwise-reversed'].citations[criterion.id]
          return {
            ...criterion,
            name: names.get(criterion.id) ?? criterion.id,
            rationales: {
              newerFirst: newerFirst?.rationale ?? null,
              olderFirst: olderFirst?.rationale ?? null
            },
            evidence: [
              ...new Set([...(newerFirst?.artifactIds ?? []), ...(olderFirst?.artifactIds ?? [])])
            ]
          }
        })
      : []
  }
}

/**
 * Compares the workspace with the best version before it. Both are read from their Git trees and
 * must pass the rubric on their own first; then the assessor is asked which is better in both orders,
 * without being told which is new. An answer that could not be had is unknown, and two that disagree
 * are a result of their own, which is never asked again.
 */
export async function compareVersions(
  args: LoopRubricComparisonArgs,
  input: string,
  database: Pick<LoopDatabase, 'connection'>,
  calls: Pick<RubricCallContext, 'store' | 'cli' | 'judgmentId'>
): Promise<LoopRubricMeasurement> {
  const { loop, signalId, iteration, compare, objectiveRevision, scope } = args
  const { workspace } = args.targets
  const { rubric, artifacts: selection } = args.rubric
  const binary = rubricAssessorBinary(loop.agent, loop.config.adaptive?.assessor)
  if (binary === null) {
    return unknown('rubric-unsupported:assessor-agent')
  }
  const context: RubricCallContext = { ...calls, binary, meter: args.meter, signal: args.signal }
  const requirements = rubricPromptText(requirementsOf(args.rubric, args, database))
  if (requirements.trim() === '') {
    return unknown('requirements-missing')
  }
  const baseline = treeOfInput(compare.baseline)
  const trees = [baseline, treeOfInput(compare.incumbent.input), treeOfInput(input)]
  const { runGit } = workspace
  if (!runGit || trees.includes(null)) {
    return unknown('versions-not-kept')
  }
  for (const tree of trees) {
    if (tree === null || !(await isTreeKept(runGit, tree))) {
      return unknown('earlier-version-unavailable')
    }
  }

  const keyOf = (binding: string): RubricMeasurementKey => ({
    loopId: loop.id,
    signalId,
    n: iteration.n,
    attempt: iteration.attempt,
    binding
  })
  const versionOf = async (judged: JudgedVersion): Promise<Version> => {
    const tree = treeOfInput(judged.input)
    const artifacts = await collectRubricArtifacts(selection, {
      workspace,
      trees: { before: baseline, after: tree },
      ...(tree === null ? {} : { fileTree: tree }),
      checks: selection.some(({ kind }) => kind === 'test-report')
        ? checkReports(args, judged, [], database)
        : []
    })
    const binding = rubricBinding({
      rubric: args.rubric,
      requirements,
      objectiveRevision,
      scope,
      input: judged.input,
      assessor: binary,
      artifacts
    })
    return { key: keyOf(binding), artifacts }
  }
  const older = await versionOf(compare.incumbent)
  const newer = await versionOf({
    iteration: { n: iteration.n, attempt: iteration.attempt },
    input
  })
  if (older.artifacts.every(({ digest }, at) => digest && digest === newer.artifacts[at]?.digest)) {
    return { value: { kind: 'comparison', result: 'tie' }, feedback: null, judgmentId: null }
  }

  // the decision only asks about versions whose constraints hold, so none is repeated here
  const sample = ({ key, artifacts }: Version) =>
    sampleRubric(context, key, { rubric: args.rubric, requirements, artifacts, constraints: [] })
  const pairKey = keyOf(
    canonicalAgentSessionDigest({ newer: newer.key.binding, older: older.key.binding })
  )
  const file = (
    judged: { assessment: ReturnType<typeof assessRubric>; calls: StoredRubricCall[] },
    comparison: LoopVersionComparisonView,
    value: LoopRubricMeasurement['value']
  ): LoopRubricMeasurement => ({
    value,
    feedback: null,
    judgmentId: context.store.saveJudgment(pairKey, context.judgmentId, {
      ...judgmentDraft(args, judged.assessment, newer.artifacts, judged.calls),
      comparison
    })
  })

  const incumbent = await sample(older)
  if (incumbent.stopped !== null) {
    return unknown(incumbent.stopped)
  }
  if (incumbent.assessment.outcome === 'unknown') {
    const reason = 'incumbent_not_verified'
    return file(
      {
        assessment: assessRubric({
          rubric,
          artifacts: newer.artifacts,
          samples: [],
          constraints: []
        }),
        calls: incumbent.calls
      },
      comparisonView(args, 'unknown', { result: 'inconclusive', reason, criteria: [] }, null),
      { kind: 'unknown', reason }
    )
  }
  const candidate = await sample(newer)
  if (candidate.stopped !== null) {
    return unknown(candidate.stopped)
  }
  const outcomes = {
    candidateOutcome: candidate.assessment.outcome,
    incumbentOutcome: incumbent.assessment.outcome
  }
  const made = [...incumbent.calls, ...candidate.calls]
  if (outcomes.candidateOutcome !== 'pass' || outcomes.incumbentOutcome !== 'pass') {
    const settled = resolvePairwise({ rubric, forward: null, reversed: null, ...outcomes })
    return file(
      { assessment: candidate.assessment, calls: made },
      comparisonView(args, outcomes.incumbentOutcome, settled, null),
      settled.reason === 'candidate_not_verified'
        ? { kind: 'unknown', reason: settled.reason }
        : { kind: 'comparison', result: settled.result }
    )
  }

  const replies: Record<Order, PairwiseReply> = {
    'pairwise-forward': NO_REPLY,
    'pairwise-reversed': NO_REPLY
  }
  let failure: string | null = null
  for (const [purpose, first, second] of [
    ['pairwise-forward', newer.artifacts, older.artifacts],
    ['pairwise-reversed', older.artifacts, newer.artifacts]
  ] as const) {
    let call = context.store.calls(pairKey, purpose).findLast(({ answers }) => answers !== null)
    if (!call) {
      const asked = await askRecorded(context, pairKey, purpose, {
        buildPrompt: (nonce) => buildPairwisePrompt({ nonce, requirements, rubric, first, second }),
        pictures: [...first, ...second].flatMap(({ picture }) => picture ?? []),
        readAnswers: (reply, nonce) => parsePairwiseReply(reply, nonce, rubric, { first, second })
      })
      if (!asked.ok) {
        return unknown(asked.stopped)
      }
      call = asked.call
    }
    made.push(call)
    const reply = PairwiseReplySchema.safeParse(call.answers)
    if (!reply.success) {
      failure = call.failure ?? 'assessor-unparseable'
      break
    }
    replies[purpose] = reply.data
  }
  const resolved = resolvePairwise({
    rubric,
    forward: replies['pairwise-forward'].preferences,
    reversed: replies['pairwise-reversed'].preferences,
    ...outcomes
  })
  return file(
    { assessment: candidate.assessment, calls: made },
    comparisonView(args, outcomes.incumbentOutcome, resolved, replies),
    failure === null
      ? { kind: 'comparison', result: resolved.result }
      : { kind: 'unknown', reason: failure }
  )
}
