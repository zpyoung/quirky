// What an agent published beside its transcript, read from the journal's `agent-data` rows. The
// rows are never paged or drawn: a reader gets the current values beside the history page, and on a
// subscription every value first and then only what changed.

import {
  AGENT_DATA_FORMATS,
  type AgentDataChange,
  type AgentDataValue,
  type AgentSessionAgentDataFields
} from '../../../shared/agent-session-agent-data'
import { compareAgentJournalItems } from '../../../shared/agent-session-journal-position'
import type { AgentJournalRenderItem } from '../../../shared/agent-session-journal-types'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { jsonBytes } from './json-string-shortening'

/** The latest written live row of each key. A revision replaces its row object, which is how a change is seen. */
export type AgentDataRows = ReadonlyMap<string, AgentJournalRenderItem>

export function withoutAgentDataItems<T extends Pick<AgentJournalRenderItem, 'body'>>(
  items: readonly T[]
): T[] {
  return items.filter((item) => item.body.kind !== 'agent-data')
}

export function readAgentDataRows(
  journal: Pick<AgentSessionJournal, 'visitItems' | 'item'>
): AgentDataRows {
  const newest = new Map<string, AgentJournalRenderItem>()
  // each agent has its own row for a key, so the row created last may hold an older write
  const writtenAt = (row: AgentJournalRenderItem) => row.writtenSequence ?? row.sequence
  journal.visitItems((itemId, _sequence, body) => {
    const row = body.kind === 'agent-data' ? journal.item(itemId) : null
    if (body.kind !== 'agent-data' || !row) {
      return
    }
    const other = newest.get(body.key)
    if (!other || writtenAt(row) > writtenAt(other)) {
      newest.set(body.key, row)
    }
  })
  return new Map(
    [...newest]
      .filter(([, { body }]) => body.kind === 'agent-data' && !body.removed)
      .sort(([, a], [, b]) => compareAgentJournalItems(a, b))
  )
}

/** A format this build cannot name is left out: one would fail a client's whole list. */
function agentDataValue({ body, itemId, observedAt }: AgentJournalRenderItem): AgentDataValue[] {
  if (body.kind !== 'agent-data') {
    return []
  }
  const format = AGENT_DATA_FORMATS.find((known) => known === body.format)
  return format
    ? [{ key: body.key, format, payload: body.payload, itemId, updatedAt: observedAt }]
    : []
}

export function agentDataValues(rows: AgentDataRows): AgentDataValue[] {
  return [...rows.values()].flatMap(agentDataValue)
}

/** Every value when `sent` is absent, else what differs from it; null when nothing does. */
export function agentDataFields(
  rows: AgentDataRows,
  sent: AgentDataRows | undefined
): AgentSessionAgentDataFields | null {
  if (!sent) {
    return { agentData: agentDataValues(rows) }
  }
  const grew = ([key, row]: [string, AgentJournalRenderItem]) =>
    jsonBytes(row.body) > jsonBytes(sent.get(key)?.body ?? null) ? 1 : 0
  // what shrank goes first, so a reader holding the session's limits has room for what grew
  const set = [...rows]
    .filter(([key, row]) => sent.get(key) !== row)
    .sort((a, b) => grew(a) - grew(b))
    .flatMap(([, row]) => agentDataValue(row))
  const removed = [...sent].flatMap(([key, row]) => {
    const current = rows.get(key)
    const held = agentDataValue(row).length > 0
    return held && (!current || agentDataValue(current).length === 0) ? [key] : []
  })
  return set.length > 0 || removed.length > 0 ? { agentDataChange: { set, removed } } : null
}

/** At least one chunk, each within `maxBytes` of JSON unless a lone entry is larger. */
export function chunkedByBytes<T>(entries: readonly T[], maxBytes: number): T[][] {
  const chunks: T[][] = [[]]
  let bytes = 0
  for (const entry of entries) {
    const size = jsonBytes(entry) + 1
    if (bytes + size > maxBytes && chunks.at(-1)!.length > 0) {
      chunks.push([])
      bytes = 0
    }
    chunks.at(-1)!.push(entry)
    bytes += size
  }
  return chunks
}

/** A removed key or a new value: the two never share a JSON type. */
function agentDataChangeOf(entries: readonly (string | AgentDataValue)[]): AgentDataChange {
  return {
    set: entries.filter((entry) => typeof entry !== 'string'),
    removed: entries.filter((entry) => typeof entry === 'string')
  }
}

/** `fields` over as many frames as `maxBytes` of values and removed keys each needs: the first
 *  says what `fields` says of its share, and the rest add theirs as changes. */
export function splitAgentDataFields(
  fields: AgentSessionAgentDataFields,
  maxBytes: number
): AgentSessionAgentDataFields[] {
  const { agentData, agentDataChange } = fields
  if (agentData) {
    const [first = [], ...rest] = chunkedByBytes(agentData, maxBytes)
    return [{ agentData: first }, ...rest.map((set) => ({ agentDataChange: { set, removed: [] } }))]
  }
  // removals go first, so no frame takes back what an earlier one set
  const entries = [...(agentDataChange?.removed ?? []), ...(agentDataChange?.set ?? [])]
  return chunkedByBytes<string | AgentDataValue>(entries, maxBytes).map((chunk) => ({
    agentDataChange: agentDataChangeOf(chunk)
  }))
}
