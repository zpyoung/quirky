// Waiting for the target of a switch to start, outside the session's serialize. A resumed segment
// whose session cannot be resumed is retried once as a fresh segment of the same harness with a full
// handoff; a start that still fails undoes the switch before anything was typed.

import { randomUUID } from 'node:crypto'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session-journal-types'
import type { AgentSessionPendingHandoff } from '../../../shared/agent-session-segment'
import type { AgentJournalSwitchItem } from '../../../shared/agent-session-switch-item'
import type { AgentSessionSwitchHarnessResult } from '../../../shared/rpc-contract/structured-agent-session-switch-params'
import type { StructuredAgentSessionStartClaim } from '../agent-session-wire/structured-agent-session-agent-start'
import { structuredAgentSessionConversationFence } from '../agent-session-wire/structured-agent-session-provider-child'
import {
  leaseReleasedAfterExit,
  reopenUnderLiveAgent,
  startFailureReason,
  switchStillLive,
  undoSwitch,
  type SwitchUndo
} from './harness-switch-undo'
import type { HarnessSwitchHost, HarnessSwitchPorts } from './harness-switch-operation'

type SwitchedResult = Extract<AgentSessionSwitchHarnessResult, { status: 'switched' }>
type RefusedResult = Extract<AgentSessionSwitchHarnessResult, { status: 'refused' }>

/** A switch whose target agent was claimed to start and has not yet proven it did. */
export type StartingSwitch = {
  claim: StructuredAgentSessionStartClaim
  result: SwitchedResult
  undo: SwitchUndo
  /** The switch row as written, for revising when the start falls back to a fresh segment. */
  row: AgentJournalSwitchItem
}

export const newSegmentId = (): string => `seg_${randomUUID()}`

/** The switch's answer once its target has started or failed to; a failed start has been undone. */
export async function settleSwitchStart(
  host: HarnessSwitchHost,
  ports: HarnessSwitchPorts,
  starting: StartingSwitch
): Promise<AgentSessionSwitchHarnessResult> {
  const { sessionId } = starting.undo
  const started = await starting.claim.outcome
  if (started.ok) {
    return starting.result
  }
  let failed = { undo: starting.undo, refusal: started.refusal }
  if (
    starting.undo.resume &&
    !started.aborted &&
    startFailureReason(started.refusal) === 'start-failed'
  ) {
    const fresh = await host.serialize(sessionId, () => restartAsFresh(host, ports, starting))
    if (fresh && 'refused' in fresh) {
      return fresh.refused
    }
    if (fresh) {
      const retried = await fresh.claim.outcome
      if (retried.ok) {
        return fresh.result
      }
      failed = { undo: fresh.undo, refusal: retried.refusal }
    }
  }
  return host.serialize(sessionId, () => undoSwitch(host, failed.undo, failed.refusal))
}

/** Moves a resumed segment that would not start aside and claims a fresh one of the same harness
 *  in its place. Null when the chat is no longer on that segment or the move failed before it
 *  changed anything. A fresh segment whose switch row cannot be revised to name it is not kept:
 *  the switch is undone and its refusal returned. */
async function restartAsFresh(
  host: HarnessSwitchHost,
  ports: HarnessSwitchPorts,
  starting: StartingSwitch
): Promise<StartingSwitch | { refused: RefusedResult } | null> {
  const { undo } = starting
  const { sessionId } = undo
  const { store, logger } = host.deps
  const live = switchStillLive(host, undo)
  if (!live || !undo.resume) {
    return null
  }
  const segmentId = newSegmentId()
  try {
    await host.stopAgent(sessionId, {
      cause: 'host-stop',
      reason: 'The earlier session could not be resumed.'
    })
    await leaseReleasedAfterExit(host, sessionId)
    const accountHome = await ports.resolveAccountHome(undo.toAgent)
    const owed: AgentSessionPendingHandoff = {
      ...(live.pendingHandoff ?? {
        switchItemId: '',
        untilItemId: null,
        carriedPrompts: [],
        planDraft: null
      }),
      kind: 'full',
      sinceItemId: null
    }
    await store.switchLiveSegment(sessionId, {
      outgoingSegmentId: undo.toSegmentId,
      endedAfterItemId: undo.resume.endedAfterItemId,
      target: {
        kind: 'fresh',
        segmentId,
        provider: undo.toAgent,
        accountHome,
        ...(live.options ? { options: live.options } : {}),
        ...(live.permissionMode === undefined ? {} : { permissionMode: live.permissionMode }),
        contextOperationId: randomUUID()
      },
      pendingHandoff: owed,
      now: host.now()
    })
  } catch (error) {
    logger.warn('restarting an unresumable harness segment as a fresh one failed', {
      scope: 'harness-switch',
      sessionId,
      error
    })
    return null
  }
  const row: AgentJournalSwitchItem = {
    ...starting.row,
    toSegmentId: segmentId,
    resumed: false,
    handoff: { state: 'fresh-fallback', reason: 'not-resumable' }
  }
  const freshUndo: SwitchUndo = { ...undo, toSegmentId: segmentId, resume: null }
  try {
    await host.sessions.get(sessionId)?.journal.appendItem(undo.identity, row, {
      fence: structuredAgentSessionConversationFence(store, sessionId),
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    })
  } catch (error) {
    logger.warn('revising the harness switch row for a fresh start failed', {
      scope: 'harness-switch',
      sessionId,
      error
    })
    return {
      refused: await undoSwitch(
        host,
        freshUndo,
        null,
        'The earlier session could not be resumed and its replacement could not be recorded.'
      )
    }
  }
  try {
    await reopenUnderLiveAgent(host, sessionId, true)
  } catch (error) {
    logger.warn('reopening the chat journal for a fresh start failed', {
      scope: 'harness-switch',
      sessionId,
      error
    })
  }
  host.publishStatus(sessionId)
  return {
    claim: host.claimAgent(sessionId),
    result: { ...starting.result, segmentId, resumed: false },
    undo: freshUndo,
    row
  }
}
