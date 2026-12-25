// Turns saved Codex and Claude chats into trajectory events. It only reads: it stores nothing,
// starts nothing and never throws on a bad row. See docs/reference/agent-trajectory-adapters.md.

import {
  agentJournalItemPosition,
  compareAgentJournalItems,
  compareAgentJournalPositions
} from '../agent-session-journal-position'
import type { AgentJournalPosition, AgentJournalRenderItem } from '../agent-session-journal-types'
import { isJournalRow, journalEvidence } from './journal-evidence'
import { JournalEvents, type PlacedStretch } from './journal-events'
import { JournalStretches, stretchAt } from './journal-stretches'
import {
  JOURNAL_ROW_LIMIT,
  JOURNAL_TRAJECTORY_AGENTS,
  type JournalGapReason,
  type JournalStretch,
  type JournalTrajectory,
  type JournalTrajectoryInput
} from './journal-trajectory-types'
import { fingerprintToken, scopeToken } from './trajectory-token'

/** The attempt a chat's own work begins in, for a caller that names a fork's parent. */
export function firstJournalAttempt(session: string): string {
  return fingerprintToken('attempt', scopeToken('session', session), 'start')
}

/** The attempt a row belongs to, or null when `lineage` doesn't prove it. */
export function journalAttemptAt(
  { lineage }: Pick<JournalTrajectory, 'lineage'>,
  item: Pick<AgentJournalRenderItem, 'sequence' | 'sequenceIndex'>
): string | null {
  return stretchAt(lineage.stretches, agentJournalItemPosition(item))?.attempt ?? null
}

export function readJournalTrajectory(received: JournalTrajectoryInput): JournalTrajectory {
  const { project, host, session, run } = received.scope
  const input: JournalTrajectoryInput = {
    ...received,
    scope: {
      project: scopeToken('project', project),
      host: scopeToken('host', host),
      session: scopeToken('session', session),
      run: scopeToken('run', run)
    }
  }
  const gaps = new Map<JournalGapReason, number>()
  const addGap = (reason: JournalGapReason, count = 1): void => {
    gaps.set(reason, (gaps.get(reason) ?? 0) + count)
  }
  const isCut = input.items.length > JOURNAL_ROW_LIMIT
  if (isCut) {
    addGap('row_limit', input.items.length - JOURNAL_ROW_LIMIT)
  }
  const rows: AgentJournalRenderItem[] = []
  for (const value of isCut ? input.items.slice(0, JOURNAL_ROW_LIMIT) : input.items) {
    if (!isJournalRow(value)) {
      addGap('unreadable_row')
    } else if (value.revision > 0) {
      // Revision 0 is a sent message no journal row holds yet.
      rows.push(value)
    }
  }
  rows.sort(compareAgentJournalItems)

  const lineage = new JournalStretches(input, firstJournalAttempt(session), addGap)
  for (const row of rows) {
    lineage.observe(row)
  }
  if (!isCut) {
    lineage.finish()
  }
  const events = new JournalEvents(input, addGap)
  for (const launch of lineage.launches) {
    if (withheld(launch.stretch, input) === null) {
      events.launch(launch)
    }
  }
  for (const row of rows) {
    const evidence = journalEvidence(row)
    const stretch = evidence && stretchAt(lineage.stretches, agentJournalItemPosition(row))
    if (!evidence || !stretch) {
      continue
    }
    const reason = withheld(stretch, input)
    if (reason === null && isPlaced(stretch)) {
      events.item(row, evidence, stretch)
    } else {
      addGap(reason ?? 'history_unknown')
    }
  }
  return {
    events: events.events,
    lineage: {
      epoch: input.epoch,
      rewinds: input.rewinds?.length ?? 0,
      through: furthestPlace(input, rows),
      stretches: lineage.stretches
    },
    gaps: Array.from(gaps, ([reason, count]) => ({ reason, count })),
    next: isCut ? JOURNAL_ROW_LIMIT : null
  }
}

function isPlaced(stretch: JournalStretch): stretch is PlacedStretch {
  return stretch.agent !== null && stretch.attempt !== null
}

function withheld(
  stretch: JournalStretch,
  { coveredAgents }: JournalTrajectoryInput
): JournalGapReason | null {
  const { agent, copied } = stretch
  if (copied) {
    return 'copied_from_parent'
  }
  if (coveredAgents === 'all' || (agent !== null && coveredAgents?.includes(agent))) {
    return 'covered_elsewhere'
  }
  if (!isPlaced(stretch)) {
    return 'history_unknown'
  }
  return JOURNAL_TRAJECTORY_AGENTS.some((known) => known === agent) ? null : 'unsupported_agent'
}

function furthestPlace(
  { epoch, history }: JournalTrajectoryInput,
  rows: readonly AgentJournalRenderItem[]
): AgentJournalPosition {
  const last = rows.at(-1)
  const read = last ? agentJournalItemPosition(last) : { sequence: 0, index: 0 }
  if (history.from !== 'lineage' || history.lineage.epoch !== epoch) {
    return read
  }
  const { through } = history.lineage
  return compareAgentJournalPositions(through, read) > 0 ? through : read
}
