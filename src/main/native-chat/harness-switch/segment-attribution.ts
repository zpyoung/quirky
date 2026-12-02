// Which harness segment made a journal item. Attribution is derived from the `switch` rows and is
// never stored per item: an item belongs to the segment the nearest earlier switch row went to, or
// to the chat's first segment when no switch came before it.

import type { AgentJournalRenderItem } from '../../../shared/agent-session-journal-types'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { AgentSessionDormantSegment } from '../../../shared/agent-session-segment'
import type { AgentJournalSwitchItem } from '../../../shared/agent-session-switch-item'

export type ItemSegment = {
  /** Absent only for a chat that never switched and carries no segment id. */
  segmentId: string | null
  /** The agent that made the item; read from the switch rows when the segment is no longer recorded. */
  agent: StructuredAgentId
  /** The segment is the one the chat runs on now. */
  live: boolean
  /** The record's own entry for a dormant segment; null when live, or no longer recorded. */
  dormant: AgentSessionDormantSegment | null
}

function switchBody(item: AgentJournalRenderItem): AgentJournalSwitchItem | null {
  return item.body.kind === 'switch' ? item.body : null
}

/** The segment that produced `itemId`; null when the journal has no such item. A switch row belongs
 *  to the segment it switched to. */
export function segmentOfItem(
  items: readonly AgentJournalRenderItem[],
  record: AgentSessionRecord,
  itemId: string
): ItemSegment | null {
  const index = items.findIndex((item) => item.itemId === itemId)
  if (index === -1) {
    return null
  }
  const switches = items.map(switchBody)
  const nearest =
    switches[index] ?? switches.slice(0, index).findLast((body) => body !== null) ?? null
  const first = switches.find((body) => body !== null) ?? null
  const segmentId = nearest
    ? nearest.toSegmentId
    : (first?.fromSegmentId ?? record.liveSegmentId ?? null)
  const agent = nearest ? nearest.toAgent : (first?.fromAgent ?? record.provider)
  const live = first === null || segmentId === (record.liveSegmentId ?? null)
  const dormant = live
    ? null
    : ((record.dormantSegments ?? []).find((segment) => segment.segmentId === segmentId) ?? null)
  return { segmentId, agent: dormant?.provider ?? (live ? record.provider : agent), live, dormant }
}

/** The segments the journal switches to after `itemId`: what a rewind to that item takes out of
 *  the chat's history. */
export function segmentsAfterItem(
  items: readonly AgentJournalRenderItem[],
  itemId: string
): ReadonlySet<string> {
  const index = items.findIndex((item) => item.itemId === itemId)
  if (index === -1) {
    return new Set()
  }
  return new Set(
    items
      .slice(index + 1)
      .map(switchBody)
      .flatMap((body) => (body ? [body.toSegmentId] : []))
  )
}
