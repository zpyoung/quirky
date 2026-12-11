import type { WorkstreamMemberSession } from '@/fork-workstreams/workstream-selectors'
import type { NativeChatSubagentEntry } from '../../../../../shared/native-chat-types'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/structured-agent-session-subagent-roster'

export type DockRow =
  | { kind: 'worker'; key: string; worker: WorkstreamMemberSession }
  | { kind: 'subagent'; key: string; entry: NativeChatSubagentEntry }

function priority(row: DockRow): number {
  if (row.kind === 'worker') {
    return row.worker.phase === 'needs-you' ? 0 : row.worker.phase === 'working' ? 3 : 4
  }
  switch (row.entry.state) {
    case 'failed':
      return 1
    case 'unverifiable':
      return 2
    default:
      return 3
  }
}

const NO_IDS: ReadonlySet<string> = new Set()

/**
 * What the dock above the composer lists: delegated workers, then subagents that failed, stopped
 * reporting or work off screen. A working subagent the tasks strip already lists (`inStrip`) stays
 * in the strip alone, so one running task never shows twice above the composer.
 */
export function dockSummary(
  roster: StructuredAgentSubagentRoster,
  workers: readonly WorkstreamMemberSession[],
  onScreen: ReadonlySet<string>,
  dismissed: ReadonlySet<string>,
  inStrip: ReadonlySet<string> = NO_IDS
) {
  const rows: DockRow[] = []
  const failures: string[] = []
  let attention = 0
  let unavailable = 0
  let visible = false
  for (const worker of workers) {
    rows.push({
      kind: 'worker',
      key: JSON.stringify(['worker', worker.hostId, worker.paneKey]),
      worker
    })
    if (worker.phase === 'needs-you') {
      attention++
    }
    visible ||= worker.phase === 'needs-you' || worker.phase === 'working'
  }
  for (const { entry, rosterItemId, rosterRevision } of roster.values()) {
    switch (entry.state) {
      case 'failed': {
        const failure = JSON.stringify([
          rosterItemId,
          entry.id,
          entry.settledAt ?? entry.startedAt ?? rosterRevision
        ])
        if (dismissed.has(failure)) {
          continue
        }
        failures.push(failure)
        visible = true
        break
      }
      case 'unverifiable':
        unavailable++
        visible = true
        break
      case 'working':
        if (inStrip.has(entry.id)) {
          continue
        }
        visible ||= !onScreen.has(entry.id)
        break
      default:
        continue
    }
    rows.push({ kind: 'subagent', key: `subagent:${entry.id}`, entry })
  }
  if (!rows.length) {
    return null
  }
  rows.sort((a, b) => priority(a) - priority(b))
  return {
    rows,
    workerCount: workers.length,
    subagentCount: rows.length - workers.length,
    attention,
    unavailable,
    failures,
    visible
  }
}
