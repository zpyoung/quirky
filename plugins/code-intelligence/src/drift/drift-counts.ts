import { outdated } from '../flow/pinned-index'
import { questionOf, type OpenIndex } from '../flow-provider'
import { answerMapping, indexOf, unanswered, type MappingQuestion } from '../mapping/mapping-answer'
import { listObjectives } from '../mapping/requirement-provider'
import { approvalOf } from '../project-approval'
import type { IndexContext } from '../refresh/index-context'
import { askVerifier, joinVerdicts } from '../verification/verdict-provider'
import type { RequirementProof } from '../verification/verification-contract'
import { rulesOfObjective } from './confirmed-rules'
import { DETECTOR, type DriftCountsAnswer } from './drift-contract'
import { judgeRules, whatChanged, type JudgedRule } from './judged-runs'

const MAX_OBJECTIVES = 4
const ELAPSED_MS = 20_000

type RunningObjective = { objectiveId: string; workspaceId: string }
type Agreement = 'true' | 'disputed' | 'missed' | 'unknown' | 'none'
type Counted = { agreements: Agreement[]; complete: boolean }

/** What the runs of the asked version show of a rule, or null when they leave it open. */
function seenIn({ judged }: JudgedRule): 'counterexample' | 'none_seen' | null {
  const results = judged.flatMap(({ run, by, judgement: { result } }) =>
    run.about === 'this_index' && by.expects.environments.includes(run.binding.environment)
      ? [result]
      : []
  )
  if (results.includes('counterexample')) {
    return 'counterexample'
  }
  return results.length > 0 && results.every((result) => result === 'none_seen')
    ? 'none_seen'
    : null
}

function agreementOf(
  seen: ReturnType<typeof seenIn>,
  proof: RequirementProof | undefined,
  isOnlyObligation: boolean
): Agreement {
  if (!seen || !proof) {
    return 'unknown'
  }
  if (proof.verified) {
    return seen === 'counterexample' ? 'disputed' : 'none'
  }
  // With several obligations, the review can have found another one unmet.
  return proof.contradicted && isOnlyObligation
    ? seen === 'counterexample'
      ? 'true'
      : 'missed'
    : 'unknown'
}

/** Null when something changed meanwhile, so nobody can say what the numbers are about. */
async function countObjective(
  question: MappingQuestion,
  { objectiveId, workspaceId }: RunningObjective
): Promise<Counted | null> {
  const { context, open, projectKey } = question
  const index = indexOf(question, { workspaceId })
  const ruled = await rulesOfObjective(question, workspaceId, { objectiveId }, index)
  if ('refusal' in ruled) {
    return null
  }
  const { scope, obligations, rules } = ruled
  const unknown = {
    agreements: rules.map((): Agreement => 'unknown'),
    complete: scope.complete
  }
  if (rules.length === 0 || !index) {
    return unknown
  }
  const [runs, answer] = await Promise.all([
    judgeRules(question, rules, obligations, { asked: index, before: null }),
    askVerifier(context, projectKey, { objectiveId })
  ])
  const verdicts = joinVerdicts(answer, scope, { workspaceId, requirementId: undefined })
  // Verdicts are about the files as they are now, so an older index has nothing to compare.
  const old = await outdated(index, questionOf(context, open).index.status)
  const changed = await whatChanged(question, {
    workspaceIds: [workspaceId],
    scope,
    indexes: [index],
    runs: runs.rules
  })
  if (!verdicts || changed) {
    return null
  }
  const obligationsOf = Map.groupBy(obligations.list, ({ requirement }) => requirement.id)
  return old
    ? unknown
    : {
        agreements: runs.rules.map((rule) => {
          const { requirementId } = rule
          const isOnly = obligationsOf.get(requirementId)?.length === 1
          return agreementOf(seenIn(rule), verdicts.proofs.get(requirementId), isOnly)
        }),
        // Runs of the index come first, so only when all of them are of it one can be left out.
        complete:
          scope.complete &&
          (runs.omitted === 0 ||
            runs.rules.every(({ judged }) => judged.some(({ run }) => run.about !== 'this_index')))
      }
}

/** Null when it takes longer. What still runs is read by nobody. */
async function within<Value>(leftMs: number, run: Promise<Value>): Promise<Value | null> {
  const late = Promise.withResolvers<null>()
  const timer = setTimeout(() => late.resolve(null), leftMs)
  try {
    return await Promise.race([run, late.promise])
  } finally {
    clearTimeout(timer)
  }
}

/** The objectives that run in a workspace of this project, or null while Heimdall can't be asked. */
async function runningObjectives({
  context,
  projectKey
}: MappingQuestion): Promise<{ running: RunningObjective[]; complete: boolean } | null> {
  const listed = await listObjectives(context, projectKey)
  const workspaces = approvalOf(await context.projects.catalog()).get(projectKey)
  return (
    listed && {
      complete: listed.complete,
      running: listed.objectives.flatMap(({ objectiveId, workspaceId, ended, status }) =>
        !ended && status === 'approved' && workspaceId && workspaces?.has(workspaceId)
          ? [{ objectiveId, workspaceId }]
          : []
      )
    }
  )
}

/** Compares recorded runs with current independent verdicts and answers with numbers only. */
export async function countBehaviorDrift(
  context: IndexContext,
  open: OpenIndex
): Promise<DriftCountsAnswer> {
  const asOfMs = Date.now()
  type Answered = { status: null; counts: DriftCountsAnswer }
  const answer = await answerMapping<Answered>(context, open, async (question) => {
    const listed = await runningObjectives(question)
    if (!listed) {
      return unanswered('unavailable', 'requirements_unavailable')
    }
    const { running } = listed
    let complete = listed.complete && running.length <= MAX_OBJECTIVES
    const agreements: Agreement[] = []
    for (const objective of running.slice(0, MAX_OBJECTIVES)) {
      const left = asOfMs + ELAPSED_MS - Date.now()
      const counted = left > 0 ? await within(left, countObjective(question, objective)) : null
      agreements.push(...(counted?.agreements ?? []))
      complete &&= counted?.complete ?? false
    }
    const count = (wanted: Agreement) => agreements.filter((one) => one === wanted).length
    return {
      status: null,
      counts: {
        status: 'ok',
        detector: DETECTOR,
        asOfMs,
        complete,
        rules: agreements.length,
        true: count('true'),
        disputed: count('disputed'),
        missed: count('missed'),
        unknown: count('unknown')
      }
    }
  })
  return answer.status === null
    ? answer.counts
    : { status: 'unavailable', reason: String(answer['reason']) }
}
