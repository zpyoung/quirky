// The rows a rewind, or its undo, carries into the epoch that replaces them.

import { isQueuedAgentJournalSubmission } from '../../../shared/agent-session-queued-submission'
import { agentJournalLinkageFields } from '../../../shared/agent-session-journal-producer'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session-journal-types'
import type { JournalReplacementItem } from './journal-epoch-replacement'
import type { journalItemProvenance } from './journal-item-provenance'

// Accepted messages keep Quirky's key in the journal; the rebuilt epoch has no submission to tie them
// to, so they take the provider's.
export function carriedSubmissionKeys(submissions: Iterable<AgentJournalSubmission>): {
  providerKey: (itemId: string) => string
  /** Messages a rebuild never carries: queued ones survive it on their own, rejected ones never ran. */
  omitted: ReadonlySet<string>
} {
  const providerKeys = new Map<string, string>()
  const omitted = new Set<string>()
  for (const submission of submissions) {
    const key = agentJournalSubmissionKey(submission.clientMessageId)
    if (isQueuedAgentJournalSubmission(submission) || submission.dispatchState === 'rejected') {
      omitted.add(key)
    } else if (submission.dispatchState === 'accepted' && submission.providerItemId) {
      providerKeys.set(key, submission.providerItemId)
    }
  }
  return { providerKey: (itemId) => providerKeys.get(itemId) ?? itemId, omitted }
}

/** `item` as the replacing epoch stores it; null when its key cannot be carried. */
export function carriedJournalItem(
  item: AgentJournalRenderItem,
  provenance: ReturnType<typeof journalItemProvenance>,
  providerKey: (itemId: string) => string
): JournalReplacementItem | null {
  const identity = parseAgentJournalItemKey(providerKey(item.itemId))
  if (!identity) {
    return null
  }
  const { ownerFence, executionOwner } = provenance
  return {
    identity,
    body: renameNamedMessage(item.body, providerKey),
    observedAt: item.observedAt,
    ...(item.turnScope ? { turnScope: item.turnScope } : {}),
    // The old fold's provenance, so a rebuild never makes a dead generation's work current.
    ownerFence: ownerFence ?? 0,
    ...(executionOwner === undefined ? {} : { executionOwner }),
    ...agentJournalLinkageFields(item)
  }
}

/** A turn record names the message that opened it, and a switch the one that carried its handoff;
 *  each follows that message to its provider key. */
function renameNamedMessage(
  body: AgentJournalItemBody,
  rename: (itemId: string) => string
): AgentJournalItemBody {
  if (body.kind === 'turn' && body.userItemId !== undefined) {
    return { ...body, userItemId: rename(body.userItemId) }
  }
  if (
    body.kind === 'switch' &&
    body.handoff.state === 'sent' &&
    body.handoff.carriedBy !== undefined
  ) {
    return { ...body, handoff: { ...body.handoff, carriedBy: rename(body.handoff.carriedBy) } }
  }
  const lifecycle = body.kind === 'status' ? body.turnLifecycle : undefined
  return body.kind === 'status' && lifecycle?.userItemId !== undefined
    ? { ...body, turnLifecycle: { ...lifecycle, userItemId: rename(lifecycle.userItemId) } }
    : body
}
