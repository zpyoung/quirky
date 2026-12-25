import { FlowBudget } from '../flow/flow-budget'
import type { PinnedIndex } from '../flow/pinned-index'
import {
  confirmWorkspace,
  hostRefusal,
  requirePublished,
  unanswered,
  type MappingAnswer,
  type MappingQuestion
} from '../mapping/mapping-answer'
import { answerChanged } from '../mapping/objective-page'
import type { ApprovedObligations } from '../mapping/obligations'
import { isStillApproved, type ApprovedScope } from '../mapping/requirement-provider'
import type { DescribedApproval } from '../observation/observation-contract'
import { comparableRuns, type AskedIndexes, type ComparableRun } from './comparable-runs'
import type { ConfirmedRule } from './confirmed-rules'
import { RunJudge, type JudgedRun, type RuledLink } from './run-judge'

export type JudgedRule = ConfirmedRule & {
  judged: { run: ComparableRun; by: RuledLink; judgement: JudgedRun }[]
}

export type RunsOfRules = {
  observed: 'none' | 'runs' | 'unavailable'
  rules: JudgedRule[]
  /** Runs that nothing was held against, because one question reads only so many. */
  omitted: number
  limits: string[]
}

/** The runs the owner approved. Null when nobody could ask, which has to leave the rest as it is. */
async function listedRuns({
  context,
  open,
  projectKey
}: MappingQuestion): Promise<readonly DescribedApproval[] | null> {
  try {
    const listed = await open.observations.status(context, projectKey, {})
    return listed.status === 'ok' ? listed.approvals : null
  } catch (error) {
    if (hostRefusal(error)) {
      throw error
    }
    return null
  }
}

/** Among links that say the same, the one with the better evidence speaks. */
function strengthOf({ result, read, doubts }: JudgedRun): number {
  if (result !== 'unknown') {
    return result === 'counterexample' ? 4 : 3
  }
  return read ? 2 : doubts.some(({ reason }) => reason === 'other_environment') ? 0 : 1
}

/** Holds each rule against each run that can be compared. */
export async function judgeRules(
  question: MappingQuestion,
  rules: readonly ConfirmedRule[],
  obligations: ApprovedObligations,
  indexes: AskedIndexes
): Promise<RunsOfRules> {
  const { open, projectKey } = question
  const approvals = await listedRuns(question)
  if (!approvals) {
    const unread = rules.map((rule) => ({ ...rule, judged: [] }))
    return { observed: 'unavailable', rules: unread, omitted: 0, limits: [] }
  }
  const { runs, omitted } = comparableRuns(approvals, indexes, open.store, projectKey)
  const budget = new FlowBudget(open.budget)
  const judge = new RunJudge(question, obligations, budget)
  const all: JudgedRule[] = []
  for (const rule of rules) {
    const judged: JudgedRule['judged'] = []
    for (const run of runs) {
      const [first, ...others] = rule.links
      let best = { run, by: first, judgement: await judge.judge(first, run) }
      for (const by of others) {
        const judgement = await judge.judge(by, run)
        best = strengthOf(judgement) > strengthOf(best.judgement) ? { run, by, judgement } : best
      }
      judged.push(best)
      await budget.breathe()
    }
    all.push({ ...rule, judged })
  }
  return {
    observed: runs.length > 0 ? 'runs' : 'none',
    rules: all,
    omitted,
    limits: [...budget.limits]
  }
}

/** Whether the approval, the grants, the indexes and the runs are still the ones that were read. */
export async function whatChanged(
  question: MappingQuestion,
  {
    workspaceIds,
    scope,
    indexes,
    runs
  }: {
    workspaceIds: readonly string[]
    scope: ApprovedScope
    indexes: readonly (PinnedIndex | null)[]
    runs: RunsOfRules['rules']
  }
): Promise<MappingAnswer | null> {
  if (!(await isStillApproved(question.context, question.projectKey, scope))) {
    return answerChanged()
  }
  for (const workspaceId of new Set(workspaceIds)) {
    await confirmWorkspace(question, workspaceId)
  }
  // Nothing below waits, so what it finds is still true when the answer leaves.
  for (const index of [
    ...indexes,
    ...runs.flatMap(({ judged }) => judged.map(({ run }) => run.index))
  ]) {
    requirePublished(question, index)
  }
  const { open, projectKey } = question
  const areThere = runs.every(({ judged }) =>
    judged.every(({ run: { approvalId }, judgement: { read } }) => {
      const now = open.observations.readable(projectKey, approvalId)
      return typeof now !== 'string' && (read === null || read.revision === now.revision)
    })
  )
  return areThere ? null : unanswered('stale', 'spans_changed')
}
