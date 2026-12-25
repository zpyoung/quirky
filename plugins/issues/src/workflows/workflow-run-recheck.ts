import { isIssueClosed } from '../issue-types'
import { matchesTrigger } from './workflow-trigger-match'
import type { IssueWriteScope } from '../issue-store'
import { readIssueMatchFacts } from '../issue-store'
import { readDefinition } from './workflow-definitions'
import { listSteps, type RunRow } from './workflow-run-rows'
import type { IssueMatchFacts } from './workflow-run-types'
import type { IssueActionSet, WorkflowDefinition, WorkflowTrigger } from './workflow-types'

function ownEdits(scope: IssueWriteScope, runId: string, def: WorkflowDefinition) {
  return listSteps(scope.db, runId).flatMap(({ stepId, state }): IssueActionSet[] => {
    const step = def.steps[stepId]
    return state === 'done' && step?.type === 'issue_action' && step.set ? [step.set] : []
  })
}

/** Relaxes only what the run's own edits changed; a value changed again since is still checked. */
function excuseOwnEdits(
  trigger: WorkflowTrigger,
  edits: IssueActionSet[],
  facts: IssueMatchFacts
): WorkflowTrigger {
  const last = edits.reduce<IssueActionSet>((merged, edit) => ({ ...merged, ...edit }), {})
  const added = new Set<string>()
  const removed = new Set<string>()
  for (const edit of edits) {
    for (const label of edit.addLabels ?? []) {
      added.add(label.toLowerCase())
      removed.delete(label.toLowerCase())
    }
    for (const label of edit.removeLabels ?? []) {
      removed.add(label.toLowerCase())
      added.delete(label.toLowerCase())
    }
  }
  const { match } = trigger
  const ownStatus = last.status === facts.status
  const wasRemoved = (label: string): boolean => removed.has(label.toLowerCase())
  return {
    ...trigger,
    inStatusDays: ownStatus ? undefined : trigger.inStatusDays,
    match: {
      ...match,
      status: ownStatus ? undefined : match.status,
      priority: last.priority === facts.priority ? undefined : match.priority,
      kind: last.kind === facts.kind ? undefined : match.kind,
      labelsAny: match.labelsAny?.some(wasRemoved) ? undefined : match.labelsAny,
      labelsAll: match.labelsAll?.filter((label) => !wasRemoved(label)),
      labelsNone: match.labelsNone?.filter((label) => !added.has(label.toLowerCase()))
    }
  }
}

/**
 * Why a run should not start work, or null when it still should. An automatic run must still
 * match its trigger, apart from what its own steps changed; a manual run only needs an open issue.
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
  const def = readDefinition(scope.db, run.workflowUid, run.workflowRev)
  const trigger = excuseOwnEdits(def.trigger, ownEdits(scope, run.id, def), facts)
  return matchesTrigger(trigger, facts, scope.now) ? null : 'the issue no longer matches'
}
