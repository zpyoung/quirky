import { isIssueClosed } from '../../../shared/issues/issue-types'
import { matchesTrigger } from '../../../shared/issues/workflows/workflow-trigger-match'
import type { IssueWriteScope } from '../issue-store'
import { readIssueMatchFacts } from '../issue-store'
import { readDefinition } from './workflow-definitions'
import type { RunRow } from './workflow-run-rows'

/**
 * Why a run should not start work, or null when it still should. An automatic run must still
 * match its trigger; a manual run only needs an open issue.
 */
export function recheckFailure(
  scope: IssueWriteScope,
  run: RunRow,
  waitingAs: 'queued' | 'held'
): string | null {
  const facts = readIssueMatchFacts(scope.db, run.issueUid)
  if (!facts) {
    return 'the issue was deleted'
  }
  if (isIssueClosed(facts.status)) {
    return `the issue was ${facts.status === 'canceled' ? 'canceled' : 'closed'} while ${waitingAs}`
  }
  if (run.origin === 'manual') {
    return null
  }
  const { trigger } = readDefinition(scope.db, run.workflowUid, run.workflowRev)
  return matchesTrigger(trigger, facts, scope.now) ? null : 'the issue no longer matches'
}
