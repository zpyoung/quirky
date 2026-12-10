import {
  isOneOffWorkstream,
  oneOffWaitingDecisionCount
} from '../../../src/shared/fork-workstreams/one-off-run'
import { isDecisionWaitingOnYou } from '../../../src/shared/fork-workstreams/workstream-questions'
import type { WorkspaceKey } from '../../../src/shared/folder-workspace-types'
import { formatStageStatus, stageDecisionBadgeLabel, type WorkstreamEntry } from './use-workstreams'

/** What a worktree row shows for the one-off run active on it. */
export type OneOffRowSummary = {
  workstreamId: string
  workstreamName: string
  stageLabel: string
  stuck: boolean
  waitingDecisionCount: number
  waitingDecisionLabel: string | null
}

/** Ordinary workstreams for the Workstreams section; one-offs only decorate their worktree row. */
export function splitOneOffEntries(entries: readonly WorkstreamEntry[]): {
  workstreams: readonly WorkstreamEntry[]
  oneOffs: readonly WorkstreamEntry[]
} {
  const workstreams: WorkstreamEntry[] = []
  const oneOffs: WorkstreamEntry[] = []
  for (const entry of entries) {
    ;(isOneOffWorkstream(entry.summary) ? oneOffs : workstreams).push(entry)
  }
  return { workstreams, oneOffs }
}

/** The key a row looks its one-off up by: the execution host and the workspace the run lives in. */
export function oneOffRowKey(hostId: string, workspaceKey: WorkspaceKey): string {
  return `${hostId}\u0000${workspaceKey}`
}

function summarize(entry: WorkstreamEntry): OneOffRowSummary | null {
  const { pipelineRun } = entry
  if (!pipelineRun) {
    return null
  }
  const { stages } = pipelineRun.definition
  const index = stages.findIndex((stage) => stage.id === pipelineRun.currentStageId)
  const stageLabel =
    index !== -1
      ? `${stages[index].name} ${index + 1}/${stages.length}`
      : pipelineRun.definition.name
  const waiting = entry.decisions.find(isDecisionWaitingOnYou)
  return {
    workstreamId: entry.summary.id,
    workstreamName: entry.summary.name,
    stageLabel,
    stuck: formatStageStatus(pipelineRun).tone === 'red',
    waitingDecisionCount: oneOffWaitingDecisionCount({ decisions: [...entry.decisions] }),
    waitingDecisionLabel: waiting ? stageDecisionBadgeLabel(waiting) : null
  }
}

/** One-off summaries by `oneOffRowKey` of the workspace each run runs in. */
export function buildOneOffRowSummaries(
  oneOffs: readonly WorkstreamEntry[]
): ReadonlyMap<string, OneOffRowSummary> {
  const byRow = new Map<string, OneOffRowSummary>()
  for (const entry of oneOffs) {
    const summary = summarize(entry)
    if (summary) {
      const { oneOff, home } = entry.summary
      byRow.set(
        oneOffRowKey(oneOff?.hostId ?? home.hostId, oneOff?.workspaceKey ?? home.workspaceKey),
        summary
      )
    }
  }
  return byRow
}
