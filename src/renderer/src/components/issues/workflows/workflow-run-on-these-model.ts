import type {
  CapSummary,
  WorkflowRunPreview
} from '../../../../../shared/issues/workflows/workflow-run-types'

export type RunOnTheseSummary = {
  selected: number
  startNow: number
  waiting: number
  /** Ticked issues whose filing branch is unmerged; they start once it merges. */
  heldForBranch: number
}

/** Issues ticked when the dialog opens: the startable ones, minus any filed from an unmerged branch. */
export function defaultTickedIssues(items: readonly WorkflowRunPreview[]): Set<string> {
  return new Set(
    items.filter((item) => item.startable && item.heldBy === null).map((item) => item.issueId)
  )
}

/** How many of the ticked issues take a free slot now, wait in line, or wait for a branch. */
export function summarizeRunOnThese(
  ticked: readonly WorkflowRunPreview[],
  cap: CapSummary
): RunOnTheseSummary {
  const heldForBranch = ticked.filter((item) => item.heldBy === 'branch').length
  const runnable = ticked.length - heldForBranch
  const freeSlots = Math.max(
    0,
    Math.min(cap.workflowMax - cap.workflowActive, cap.hostMax - cap.hostActive)
  )
  const startNow = Math.min(runnable, freeSlots)
  return { selected: ticked.length, startNow, waiting: runnable - startNow, heldForBranch }
}

/** The distinct plan summaries the ticked issues would be approved for, in first-seen order. */
export function approvedPlanSummaries(ticked: readonly WorkflowRunPreview[]): string[] {
  const seen = new Set<string>()
  for (const item of ticked) {
    if (item.plan) {
      seen.add(item.plan.summary)
    }
  }
  return [...seen]
}
