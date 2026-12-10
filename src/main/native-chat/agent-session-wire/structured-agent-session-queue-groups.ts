import type { AgentJournalMessageItem } from '../../../shared/agent-session-journal-types'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { queueBatchBodyEligible } from '../../../shared/agent-session-queue-batch'
import { SendBody } from '../../../shared/rpc-contract/structured-agent-session-message-params'
import { structuralValuesEqual } from '../../../shared/structural-value-equality'
import type { QueuedMessageRow } from '../agent-session-journal/queued-message-table'

export function sameQueuedExecution(
  a: QueuedMessageRow,
  b: QueuedMessageRow,
  liveAgent: StructuredAgentId
): boolean {
  return (
    (a.agent ?? liveAgent) === (b.agent ?? liveAgent) &&
    structuralValuesEqual(a.options ?? {}, b.options ?? {})
  )
}

export function queueExecutionGroups(
  rows: readonly QueuedMessageRow[],
  liveAgent: StructuredAgentId
): QueuedMessageRow[][] {
  const groups: QueuedMessageRow[][] = []
  for (const row of rows) {
    const last = groups.at(-1)
    const head = last?.[0]
    if (last && head && sameQueuedExecution(head, row, liveAgent)) {
      last.push(row)
    } else {
      groups.push([row])
    }
  }
  return groups
}

export function nextQueuedExecutionGroup(
  rows: readonly QueuedMessageRow[],
  head: QueuedMessageRow,
  edited: ReadonlySet<string>
): QueuedMessageRow[] {
  const group = [head]
  if (!head.batchGroup || !queueBatchBodyEligible(head.body)) {
    return group
  }
  for (const row of rows.slice(rows.indexOf(head) + 1)) {
    if (row.state === 'dispatched' || row.state === 'withdrawn') {
      continue
    }
    if (
      row.batchGroup !== head.batchGroup ||
      row.state !== 'waiting' ||
      row.holdReason ||
      edited.has(row.messageId) ||
      !queueBatchBodyEligible(row.body)
    ) {
      break
    }
    group.push(row)
  }
  return group
}

export function combinedQueueBody(
  rows: readonly QueuedMessageRow[]
): AgentJournalMessageItem | null {
  if (rows.length === 1 && rows[0]) {
    return rows[0].body
  }
  const blocks: AgentJournalMessageItem['blocks'] = []
  const skills = new Map<string, NonNullable<AgentJournalMessageItem['skills']>[number]>()
  for (const [index, { body }] of rows.entries()) {
    const heading = `${index === 0 ? '' : '\n\n---\n\n'}Queued #${index + 1}\n\n`
    const first = body.blocks[0]
    if (first?.type === 'text') {
      blocks.push({ type: 'text', text: heading + first.text }, ...body.blocks.slice(1))
    } else {
      blocks.push({ type: 'text', text: heading }, ...body.blocks)
    }
    for (const skill of body.skills ?? []) {
      skills.set(skill.name, skill)
    }
  }
  const parsed = SendBody.safeParse({
    kind: 'message',
    role: 'user',
    blocks,
    ...(skills.size ? { skills: [...skills.values()] } : {})
  })
  return parsed.success ? parsed.data : null
}
