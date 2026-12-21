// What an agent published beside its transcript, read from the journal's `agent-data` rows. The
// rows are never paged or drawn: a reader gets the current values beside the history page, and on a
// subscription every value first and then only what changed.

import {
  AGENT_DATA_FORMATS,
  type AgentDataValue,
  type AgentSessionAgentDataFields
} from '../../../shared/agent-session-agent-data'
import { compareAgentJournalItems } from '../../../shared/agent-session-journal-position'
import type { AgentJournalRenderItem } from '../../../shared/agent-session-journal-types'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { jsonBytes } from './json-string-shortening'

/** The live row of each key. A revision replaces its row object, which is how a change is seen. */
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
  journal.visitItems((itemId, sequence, body) => {
    if (body.kind !== 'agent-data' || (newest.get(body.key)?.sequence ?? -1) > sequence) {
      return
    }
    const row = journal.item(itemId)
    if (row) {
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
  const set = [...rows].flatMap(([key, row]) => (sent.get(key) === row ? [] : agentDataValue(row)))
  const removed = [...sent.keys()].filter((key) => !rows.has(key))
  return set.length > 0 || removed.length > 0 ? { agentDataChange: { set, removed } } : null
}

function chunkedByBytes(values: readonly AgentDataValue[], maxBytes: number): AgentDataValue[][] {
  const chunks: AgentDataValue[][] = [[]]
  let bytes = 0
  for (const value of values) {
    const size = jsonBytes(value) + 1
    if (bytes + size > maxBytes && chunks.at(-1)!.length > 0) {
      chunks.push([])
      bytes = 0
    }
    chunks.at(-1)!.push(value)
    bytes += size
  }
  return chunks
}

/** `fields` over as many frames as `maxBytes` of values each needs: the first says what `fields`
 *  says of its share, and the rest add theirs as changes. */
export function splitAgentDataFields(
  fields: AgentSessionAgentDataFields,
  maxBytes: number
): AgentSessionAgentDataFields[] {
  const { agentData, agentDataChange } = fields
  const [first = [], ...rest] = chunkedByBytes(agentData ?? agentDataChange?.set ?? [], maxBytes)
  return [
    agentDataChange
      ? { agentDataChange: { set: first, removed: agentDataChange.removed } }
      : { agentData: first },
    ...rest.map((set) => ({ agentDataChange: { set, removed: [] } }))
  ]
}
