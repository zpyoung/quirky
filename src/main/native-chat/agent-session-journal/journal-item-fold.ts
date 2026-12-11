// Folding one item write into the render model: the revision, tombstone and creating-write rules
// the reducer header states. Turn scope is the creating write's too, with one exception, which the
// submission fold owns: a queued message's scope and position are its handover's.

import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import { parseAgentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  agentJournalLinkageFields,
  isRootAgentJournalItem,
  namesAgentJournalProducer
} from '../../../shared/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'
import { mergeNativeChatToolTiming } from '../../../shared/native-chat-tool-identity'
import type { JournalReducerState } from './journal-reducer'

export function statedOrDerivedTurnScope(
  state: JournalReducerState,
  write: { body: AgentJournalItemBody; turnScope?: AgentJournalTurnScope }
): AgentJournalTurnScope {
  return write.turnScope ?? state.derivedTurnScope.scopeFor(write.body)
}

export function upsertJournalItem(
  state: JournalReducerState,
  itemId: string,
  revision: number,
  next: AgentJournalRenderItem,
  /** The write's fence, and the provenance it states (`JournalItemRow.ownerFence`), which only
   *  creation reads: a revision keeps the item's. A stated `executionOwner` moves on any write. */
  fences: { fence: number; ownerFence?: number; executionOwner?: number }
): void {
  const tombstoned = state.tombstones.get(itemId)
  if (tombstoned !== undefined && revision <= tombstoned) {
    return
  }
  const existing = state.items.get(itemId)
  if (existing && revision <= existing.revision) {
    return
  }
  state.derivedTurnScope.observe(itemId, isRootAgentJournalItem(next), existing?.body, next.body)
  if (fences.executionOwner !== undefined) {
    state.itemExecutionOwners.set(itemId, fences.executionOwner)
  }
  if (!existing) {
    state.items.set(itemId, next)
    state.queueFailure.observe(next, state.items, next.sequence)
    state.itemFences.set(itemId, fences.ownerFence ?? fences.fence)
    state.tombstones.delete(itemId)
    return
  }
  // Creation sequence is the ordering key; a revision refreshes content only.
  // `observedAt` is pinned with it: clients sort the timeline by that timestamp,
  // so letting a revision advance it makes the row jump past everything that
  // landed in between — the provider's own echo of a send revises the submission
  // row, which relocated the user's bubble below later rows.
  const submitted =
    existing.body.kind === 'message' &&
    existing.body.role === 'user' &&
    parseAgentJournalItemKey(itemId)?.provider === 'quirky'
  const { sequenceIndex: _revisedAt, ...revised } = next
  const adopted = {
    ...revised,
    // Settlements, prompt answers and reopen sweeps revise rows any agent wrote
    // without naming one; each would otherwise hand a subagent's row to the session.
    ...(namesAgentJournalProducer(next) ? {} : agentJournalLinkageFields(existing)),
    // Provider history may normalize text or omit local attachments from the original send.
    body: submitted ? existing.body : withObservedToolTiming(existing.body, next.body),
    sequence: existing.sequence,
    ...(existing.sequenceIndex !== undefined ? { sequenceIndex: existing.sequenceIndex } : {}),
    observedAt: existing.observedAt,
    turnScope: existing.turnScope ?? next.turnScope
  }
  state.items.set(itemId, adopted)
  state.queueFailure.observe(adopted, state.items, next.sequence)
  state.tombstones.delete(itemId)
}

/** A call's interval is observed once: settlements, stream updates and reopen sweeps rewrite the
 *  row without it, and a later start must not move the one the host first saw. */
function withObservedToolTiming(
  existing: AgentJournalItemBody,
  next: AgentJournalItemBody
): AgentJournalItemBody {
  if (existing.kind !== 'tool-call' || next.kind !== 'tool-call' || !existing.timing) {
    return next
  }
  const timing = mergeNativeChatToolTiming(existing.timing, next.timing)
  return timing ? { ...next, timing } : next
}

export function removeJournalItem(
  state: JournalReducerState,
  itemId: string,
  revision: number
): void {
  const existing = state.items.get(itemId)
  if (existing && revision <= existing.revision) {
    return
  }
  const tombstoned = state.tombstones.get(itemId)
  if (tombstoned !== undefined && revision <= tombstoned) {
    return
  }
  if (existing) {
    state.derivedTurnScope.observe(
      itemId,
      isRootAgentJournalItem(existing),
      existing.body,
      undefined
    )
    const turnId = readAgentJournalTurn(existing.body)?.turnId
    if (turnId !== undefined) {
      state.removedTurnIds.add(turnId)
    }
  }
  state.tombstones.set(itemId, revision)
  state.items.delete(itemId)
  state.queueFailure.remove(itemId, state.items, state.lastSequence)
  state.itemFences.delete(itemId)
  state.itemExecutionOwners.delete(itemId)
}
