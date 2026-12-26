import { issueOutcomes, type IssueOutcome, type OutcomeState } from '../outcomes/issue-outcomes'
import { OutcomeLedger } from '../outcomes/outcome-ledger'
import { attributeWork } from '../outcomes/work-attribution'
import type { EvaluationsDb } from '../store/evaluations-db'
import { RunObservations } from '../store/run-observations'
import { issuesOfChats } from '../work-evidence/issue-chats'
import type { StoredLoop, StoredLoops } from './loop-store'

/** What became of a loop's work. The loop's own checks never count, because nobody else made them. */
export type LoopOutcome = {
  state: OutcomeState
  /** `loop` says why nobody can tell from the issue, and `issue` says what became of the issue. */
  from: 'loop' | 'issue'
  reason: string
}

export type JudgedLoop = Omit<StoredLoop, 'links'> & {
  links: (StoredLoop['links'][number] & { issueId: string | null })[]
  outcome: LoopOutcome
  issueId: string | null
  /** The outcome is the issue's, and a problem came after its window. */
  laterProblem: boolean
  /** Recorded for the issue. */
  taskClass: string | null
  risk: string | null
}

const unclear = (reason: string, state: OutcomeState = 'unknown'): LoopOutcome => ({
  state,
  from: 'loop',
  reason
})

function outcomeOf(
  { summary, link, isUnreadable }: StoredLoop,
  issue: IssueOutcome | undefined,
  { hasRule, workers }: { hasRule: boolean; workers: number }
): LoopOutcome {
  if (!summary) {
    return unclear('loop_unreadable')
  }
  if (summary.purpose !== 'live') {
    return unclear('loop_not_live')
  }
  if (summary.state === 'open') {
    // it may have ended since it could last be read
    return isUnreadable ? unclear('loop_unreadable') : unclear('loop_open', 'pending')
  }
  if (!link) {
    return unclear('issue_not_linked')
  }
  if (!hasRule) {
    return unclear('success_rule_missing')
  }
  if (!issue) {
    return unclear('issue_not_stored')
  }
  if (workers > 1) {
    return unclear('issue_shared')
  }
  // whatever came of the issue then, someone else did it, even if this loop delivered it again
  if (issue.firstDeliveredAt !== null && issue.firstDeliveredAt < summary.startedAt) {
    return unclear('delivered_before_loop')
  }
  if (issue.state === 'failed' && issue.givenUpAt !== null && issue.givenUpAt < summary.startedAt) {
    return unclear('failed_before_loop')
  }
  return { state: issue.state, from: 'issue', reason: issue.reason }
}

/** Under the success rule in force. An issue that others also worked on proves nothing for a loop. */
export function judgeLoops(
  db: EvaluationsDb,
  projectKey: string,
  stored: StoredLoops,
  now: number
): JudgedLoop[] {
  const ledger = new OutcomeLedger(db, projectKey)
  const [current] = ledger.rules()
  const records = ledger.records()
  const names = new Map(records.issues.map(({ key, id }) => [key, id]))
  const loopsOf = stored.loopsByIssue()
  const looped = new Set(loopsOf.keys())
  const attribution = attributeWork(records, new RunObservations(db).runs(projectKey))
  const outcomes = current ? issueOutcomes(records, attribution, current.rule, now, loopsOf) : []
  const chatted = issuesOfChats(db, projectKey, attribution, looped)
  const byKey = new Map(outcomes.map((issue) => [issue.key, issue]))
  return stored.list().map((loop) => {
    const key = loop.link?.issueKey ?? ''
    const issue = byKey.get(key)
    const workers =
      (loopsOf.get(key)?.length ?? 0) +
      (issue ? issue.runs.length + issue.laterRuns : 0) +
      (chatted.has(key) ? 1 : 0)
    const outcome = outcomeOf(loop, issue, { hasRule: current !== undefined, workers })
    return {
      ...loop,
      links: loop.links.map((link) => ({
        ...link,
        issueId: names.get(link.issueKey ?? '') ?? null
      })),
      outcome,
      issueId: names.get(key) ?? null,
      laterProblem: outcome.from === 'issue' && issue?.laterProblem === true,
      taskClass: issue?.taskClass ?? null,
      risk: issue?.risk ?? null
    }
  })
}
