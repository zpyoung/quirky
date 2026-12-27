// What a chat started with a time or cost limit may do: whether its agent may start, with how much
// money, and which changes it takes.

import {
  isLimitedAgentSession,
  readAgentSessionLaunchBounds,
  UNREADABLE_LAUNCH_BOUNDS,
  type AgentSessionLaunchBounds,
  type AgentSessionLimitEnd
} from '../../../shared/agent-session-launch-bounds'
import { providerDiagnostic, withProviderDiagnostic } from '../../../shared/agent-session-failure'
import { isQueuedAgentJournalSubmission } from '../../../shared/agent-session-queued-submission'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import { agentSessionSpend, MICROS_PER_USD } from '../../../shared/agent-session-spend'
import { refuse, type AgentSessionWireRefusal } from '../../../shared/agent-session-wire'
import type { AgentSessionRecordStore } from '../../runtime/agent-session-record-store'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { AgentSessionPreSpawnError } from './structured-agent-session-adapter'

/** Ends chats that were started with limits. */
export type StructuredAgentSessionLimitEndings = {
  /** An agent of the chat is about to start: from here its deadline is watched. */
  watch(sessionId: string, deadlineAt: number): void
  /** Resolves after the first attempt; an agent not proven gone is stopped again until it is. */
  end(sessionId: string, cause: AgentSessionLimitEnd): Promise<void>
}

function limitReached(message: string): AgentSessionPreSpawnError {
  return new AgentSessionPreSpawnError(new Error(message), { reason: 'chatLimitReached' })
}

/** Saves why a limit ended the chat. The first money or time end stays. */
export async function recordAgentSessionLimitEnd(
  store: Pick<AgentSessionRecordStore, 'transitionHandoff'>,
  sessionId: string,
  endedBy: AgentSessionLimitEnd
): Promise<void> {
  await store.transitionHandoff(sessionId, (record) => {
    const bounds = readAgentSessionLaunchBounds(record)
    return bounds === null ||
      bounds === 'unreadable' ||
      bounds.endedBy === 'cost' ||
      bounds.endedBy === 'time'
      ? record
      : { ...record, launchBounds: { ...bounds, endedBy } }
  })
}

/** Saves which tools a read-only chat's agent had too many, so no later start pays for it again. */
export async function recordAgentSessionToolsProblem(
  store: Pick<AgentSessionRecordStore, 'transitionHandoff'>,
  sessionId: string,
  problem: string
): Promise<void> {
  await store.transitionHandoff(sessionId, (record) => {
    const bounds = readAgentSessionLaunchBounds(record)
    return bounds === null || bounds === 'unreadable' || bounds.access === undefined
      ? record
      : { ...record, launchBounds: { ...bounds, toolsProblem: problem.slice(0, 1000) } }
  })
}

type LimitJournal = Pick<AgentSessionJournal, 'snapshot' | 'submissions'>

/** Why a limited chat can't go on. */
export type AgentSessionLimitProblem = {
  code: 'limit_reached' | 'spend_unknown' | 'access_unsupported'
  message: string
  /** The time ran out before the chat used anything, so no stop has recorded it. */
  isUnusedAtDeadline?: true
}

/** What a limited chat may still spend, in USD where its cost is limited, or why it can't go on. */
export function limitedAgentSessionAllowance(
  bounds: AgentSessionLaunchBounds,
  journal: LimitJournal,
  exceptClientMessageId?: string
): { budgetUsd: number | undefined } | { problem: AgentSessionLimitProblem } {
  if (bounds.toolsProblem) {
    return { problem: { code: 'access_unsupported', message: bounds.toolsProblem } }
  }
  const reached = (message: string) => ({ problem: { code: 'limit_reached' as const, message } })
  if (bounds.endedBy === 'cost' || bounds.endedBy === 'time') {
    return reached(`This chat was ended by its ${bounds.endedBy} limit.`)
  }
  const spend = agentSessionSpend(journal.snapshot().items)
  // Wall clock, not the host's clock: a paused clock must not lengthen the time.
  if (bounds.deadlineAt !== undefined && bounds.deadlineAt <= Date.now()) {
    const { problem } = reached('The time limit of this chat has passed.')
    return spend.isKnown || spend.isMissing
      ? { problem }
      : { problem: { ...problem, isUnusedAtDeadline: true } }
  }
  if (bounds.costMicros === undefined) {
    return { budgetUsd: undefined }
  }
  const isLost = journal
    .submissions()
    .some(
      (submission) =>
        submission.clientMessageId !== exceptClientMessageId &&
        (submission.dispatchState === 'unknown' ||
          (submission.dispatchState === 'pending' && !isQueuedAgentJournalSubmission(submission)))
    )
  if (spend.isMissing || isLost) {
    return {
      problem: {
        code: 'spend_unknown',
        message: 'Quirky does not know what this chat has spent.'
      }
    }
  }
  const leftMicros = bounds.costMicros - spend.micros
  return leftMicros <= 0
    ? reached('The cost limit of this chat is spent.')
    : { budgetUsd: leftMicros / MICROS_PER_USD }
}

/**
 * Every start of an agent passes here, one a person asked for too. A limited chat with nothing
 * left, or whose spend can't be told, starts nothing. Answers what the agent may spend, in USD.
 */
export async function admitLimitedAgentSessionStart(
  deps: {
    store: Pick<AgentSessionRecordStore, 'transitionHandoff'>
    chatLimits?: StructuredAgentSessionLimitEndings
  },
  record: AgentSessionRecord,
  openJournal: () => Promise<LimitJournal>
): Promise<number | undefined> {
  const bounds = readAgentSessionLaunchBounds(record)
  if (bounds === null) {
    return undefined
  }
  if (bounds === 'unreadable') {
    throw limitReached(UNREADABLE_LAUNCH_BOUNDS)
  }
  const allowance = limitedAgentSessionAllowance(bounds, await openJournal())
  if ('problem' in allowance) {
    if (allowance.problem.code === 'access_unsupported') {
      const { message } = allowance.problem
      throw new AgentSessionPreSpawnError(
        withProviderDiagnostic(new Error(message), providerDiagnostic(message, 'log')),
        { reason: 'extraToolsOffered' }
      )
    }
    if (allowance.problem.isUnusedAtDeadline) {
      await recordAgentSessionLimitEnd(deps.store, record.sessionId, 'time')
    }
    throw limitReached(allowance.problem.message)
  }
  if (bounds.endedBy !== undefined) {
    await deps.store.transitionHandoff(record.sessionId, (latest) => {
      const { endedBy: _ended, ...running } = bounds
      return { ...latest, launchBounds: running }
    })
  }
  if (bounds.deadlineAt !== undefined) {
    deps.chatLimits?.watch(record.sessionId, bounds.deadlineAt)
  }
  return allowance.budgetUsd
}

/**
 * Why a send about to be handed to an already-running agent must not be forwarded, or null when
 * it may. Mirrors `admitLimitedAgentSessionStart` exactly — unreadable bounds and a missing
 * record are typed `chatLimitReached`, a tools problem is typed `extraToolsOffered` — checked
 * at dispatch so a chat whose known spend already passed its limit forwards nothing billable
 * to its live agent. The submission being dispatched is skipped by the allowance's lost-send
 * predicate, as a queued start is. A record without bounds keeps its ordinary dispatch.
 */
export function limitedAgentSessionDispatchRefusal(
  record: { launchBounds?: AgentSessionRecord['launchBounds'] } | null,
  journal: LimitJournal,
  exceptClientMessageId: string
): AgentSessionPreSpawnError | null {
  if (record === null) {
    return limitReached(UNREADABLE_LAUNCH_BOUNDS)
  }
  const bounds = readAgentSessionLaunchBounds(record)
  if (bounds === null) {
    return null
  }
  if (bounds === 'unreadable') {
    return limitReached(UNREADABLE_LAUNCH_BOUNDS)
  }
  const allowance = limitedAgentSessionAllowance(bounds, journal, exceptClientMessageId)
  if (!('problem' in allowance)) {
    return null
  }
  if (allowance.problem.code === 'access_unsupported') {
    const { message } = allowance.problem
    return new AgentSessionPreSpawnError(
      withProviderDiagnostic(new Error(message), providerDiagnostic(message, 'log')),
      { reason: 'extraToolsOffered' }
    )
  }
  return limitReached(allowance.problem.message)
}
/** A change that would let a limited chat escape or lose count of its limits; null for any other chat. */
export function limitedAgentSessionRefusal(
  record: Pick<AgentSessionRecord, 'launchBounds'> | null | undefined
): AgentSessionWireRefusal | null {
  return record && isLimitedAgentSession(record)
    ? refuse(
        'agent_session_operation_invalid',
        { reason: 'limitedChat' },
        "This chat was started with limits or without the person's own settings and does not take this change."
      )
    : null
}
