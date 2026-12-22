import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../../shared/agent-session-journal-producer'

/** Which harness made a row, by the switch rows around it, as the built-in turns name theirs. */
export function agentsAlongJournal(
  rows: readonly AgentJournalRenderItem[],
  sessionAgent: string
): (row: AgentJournalRenderItem) => string {
  const switches = rows.flatMap((row) =>
    row.body.kind === 'switch' && isRootAgentJournalItem(row)
      ? [{ sequence: row.sequence, from: row.body.fromAgent, to: row.body.toAgent }]
      : []
  )
  return (row) =>
    switches.findLast((entry) => entry.sequence < row.sequence)?.to ??
    switches[0]?.from ??
    sessionAgent
}
