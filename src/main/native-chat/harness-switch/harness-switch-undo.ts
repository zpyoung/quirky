// Putting a chat back on the segment it left when the target of a switch could not start, and the
// two steps a switch and its undo share.

import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemIdentity
} from '../../../shared/agent-session-journal-types'
import { agentSessionLeaseIsReleased } from '../../../shared/agent-session-lease-adjudication'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { AgentSessionPendingHandoff } from '../../../shared/agent-session-segment'
import { switchItemAgentLabel } from '../../../shared/agent-session-switch-item'
import type { AgentSessionWireRefusal } from '../../../shared/agent-session-wire'
import type { AgentSessionSwitchHarnessResult } from '../../../shared/rpc-contract/structured-agent-session-switch-params'
import { releaseLeaseOfEndedStructuredAgentSessionChild } from '../agent-session-wire/structured-agent-session-child-close'
import { structuredAgentSessionConversationFence } from '../agent-session-wire/structured-agent-session-provider-child'
import type { HarnessSwitchHost } from './harness-switch-operation'

type RefusedResult = Extract<AgentSessionSwitchHarnessResult, { status: 'refused' }>

export type SwitchUndo = {
  sessionId: string
  fromAgent: StructuredAgentId
  toAgent: StructuredAgentId
  fromSegmentId: string
  toSegmentId: string
  /** The segment the target resumed, when it did; it goes back to where it ended. */
  resume: { endedAfterItemId: string | null } | null
  identity: AgentJournalItemIdentity
  /** What the previous segment still owed its next send, put back exactly if the switch undoes. */
  previousPendingHandoff: AgentSessionPendingHandoff | null
}

/** Whether the chat's lease is released, writing the release the ended child's proof allows when
 *  its exit handler could not. */
export async function leaseReleasedAfterExit(
  host: HarnessSwitchHost,
  sessionId: string
): Promise<boolean> {
  const released = (): boolean => {
    const lease = host.deps.store.getRecord(sessionId)?.lease
    return lease !== undefined && agentSessionLeaseIsReleased(lease)
  }
  if (!released()) {
    await releaseLeaseOfEndedStructuredAgentSessionChild(
      { deps: host.deps, sessions: host.sessions, now: host.now },
      sessionId
    )
  }
  return released()
}

/** The journal's identity names the agent it was opened for, so the new agent gets its own open. */
export async function reopenUnderLiveAgent(
  host: HarnessSwitchHost,
  sessionId: string,
  keepQueueRunning = false
): Promise<void> {
  if (!(await host.closeConversation(sessionId))) {
    host.deps.logger.warn('a harness switch could not close the chat journal to reopen it', {
      scope: 'harness-switch',
      sessionId
    })
    return
  }
  await host.open(sessionId, keepQueueRunning ? { harnessRebind: true } : undefined)
}

/** The chat's record while it is still the one this switch made live, else null: a newer switch has
 *  its own segment or its own switch row, and a rollback of this one must leave it alone. */
export function switchStillLive(
  host: HarnessSwitchHost,
  undo: SwitchUndo
): AgentSessionRecord | null {
  const { sessionId } = undo
  const live = host.deps.store.getRecord(sessionId)
  if (
    live?.liveSegmentId === undo.toSegmentId &&
    live.pendingHandoff?.switchItemId === agentJournalItemKey(undo.identity)
  ) {
    return live
  }
  host.deps.logger.warn('skipped undoing a harness switch the chat has moved past', {
    scope: 'harness-switch',
    sessionId,
    toSegmentId: undo.toSegmentId
  })
  return null
}

/** Puts the chat back on the segment it left: the target is stopped, the previous segment is live
 *  again, and the switch row becomes an error row saying why. A chat that has moved past this
 *  switch is left as it is; the refusal is still this switch's. */
export async function undoSwitch(
  host: HarnessSwitchHost,
  undo: SwitchUndo,
  refusal: AgentSessionWireRefusal | null,
  failure?: string
): Promise<RefusedResult> {
  const { sessionId } = undo
  const { store, logger } = host.deps
  const detail = failure ?? refusal?.message ?? 'The agent did not start.'
  const refused = (): RefusedResult => ({
    status: 'refused',
    reason: startFailureReason(refusal),
    detail
  })
  if (!switchStillLive(host, undo)) {
    return refused()
  }
  try {
    await host.stopAgent(sessionId, { cause: 'host-stop', reason: detail })
    await leaseReleasedAfterExit(host, sessionId)
    await store.switchLiveSegment(sessionId, {
      outgoingSegmentId: undo.toSegmentId,
      endedAfterItemId: undo.resume?.endedAfterItemId ?? null,
      ...(undo.resume ? {} : { discardOutgoing: true as const }),
      target: { kind: 'resume', segmentId: undo.fromSegmentId },
      pendingHandoff: undo.previousPendingHandoff,
      now: host.now()
    })
    await writeSwitchFailureRow(host, undo, detail)
    await reopenUnderLiveAgent(host, sessionId, true)
    host.publishStatus(sessionId)
  } catch (error) {
    logger.warn('undoing a harness switch failed', { scope: 'harness-switch', sessionId, error })
  }
  return refused()
}

/** Best effort: the chat is already back on its previous segment, so a row that cannot be written
 *  costs the explanation and nothing else. */
async function writeSwitchFailureRow(
  host: HarnessSwitchHost,
  undo: SwitchUndo,
  detail: string
): Promise<void> {
  const { sessionId } = undo
  const { store, logger } = host.deps
  try {
    await host.sessions.get(sessionId)?.journal.appendItem(
      undo.identity,
      {
        kind: 'status',
        text: `Couldn't start ${switchItemAgentLabel(undo.toAgent)}: ${detail.replace(/\.$/, '')}. The chat stays on ${switchItemAgentLabel(undo.fromAgent)}.`,
        tone: 'error'
      },
      {
        fence: structuredAgentSessionConversationFence(store, sessionId),
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
  } catch (error) {
    logger.warn('writing the harness switch failure row failed', {
      scope: 'harness-switch',
      sessionId,
      error
    })
  }
}

export function startFailureReason(
  refusal: AgentSessionWireRefusal | null
): RefusedResult['reason'] {
  const reason =
    refusal?.details && 'reason' in refusal.details ? refusal.details.reason : undefined
  if (reason === 'notSignedIn') {
    return 'not-signed-in'
  }
  return reason === 'cliMissing' || reason === 'runtimeNotInstalled'
    ? 'not-installed'
    : 'start-failed'
}
