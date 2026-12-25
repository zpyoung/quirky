// A child the chat outgrew (signed out, launched with another permission mode, or superseded by its
// provider) is replaced before the next send: agents read their login and mode only when they start.

import { readWholeAgentSessionFailureFact } from '../../../shared/agent-session-failure'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import type { AgentJournalSubmission } from '../../../shared/agent-session-journal-types'
import type { AgentChildWorkView } from '../../../shared/agent-status-child-work-view'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import type { StructuredAgentSessionHostSession } from './structured-agent-session-host-types'
import {
  structuredAgentSessionChildHasOpenWork,
  type StructuredAgentSessionChildWorkReads
} from './structured-agent-session-idle-sweep'
import type { StructuredAgentSessionLogger } from './structured-agent-session-logger'
import type { AgentChatPermissionMode } from '../../../shared/agent-chat-permission-mode'
import { AgentSessionPreSpawnError } from './structured-agent-session-adapter'

/** What the check reads of a conversation; every read skips building a snapshot. */
type OutgrownChildReading = Pick<StructuredAgentSessionHostSession, 'child'> & {
  journal: Pick<AgentSessionJournal, 'visitItemsWithLinkage' | 'itemFence' | 'newestTurn'> & {
    submissions(): readonly Pick<AgentJournalSubmission, 'dispatchState' | 'fence' | 'rejection'>[]
  }
}

function signedOut(failure: unknown): boolean {
  const fact = readWholeAgentSessionFailureFact(failure)
  // A refused replacement login is not evidence against the child we kept.
  return fact?.kind === 'notSignedIn' && fact.refusal?.details?.reason !== 'notSignedIn'
}

/** The running child itself said it is not signed in through a rejected send or a row it wrote.
 *  Its fence scopes both to this child, so a new one has nothing. */
export function structuredAgentSessionChildReportedSignedOut(
  session: OutgrownChildReading
): boolean {
  const { child, journal } = session
  if (!child || child.phase === 'starting' || child.close) {
    return false
  }
  if (
    journal
      .submissions()
      .some(
        (submission) =>
          submission.dispatchState === 'rejected' &&
          submission.fence === child.fence &&
          signedOut(submission.rejection)
      )
  ) {
    return true
  }
  // The session's own agent only: a subagent's sign-in failure says nothing about its parent.
  let found = false
  journal.visitItemsWithLinkage((itemId, _sequence, body, attribution) => {
    found ||=
      body.kind === 'status' &&
      isRootAgentJournalItem(attribution) &&
      signedOut(body.failure) &&
      journal.itemFence(itemId) === child.fence
  })
  return found
}

/** Child work that settled after the lead's newest turn ended: the lead may still owe the turn
 *  that reads its result, which journals nothing until it opens. The idle sweep's window covers
 *  this; a restart before the next send has none, so it waits for that turn. */
function owesWakeUp(
  journal: Pick<AgentSessionJournal, 'newestTurn'>,
  childWork: readonly AgentChildWorkView[] | undefined
): boolean {
  const ended = journal.newestTurn()?.completedAt
  return (childWork ?? []).some(
    (work) => work.settledAt !== undefined && (ended === undefined || work.settledAt > ended)
  )
}

/** Loop-free: a start launches with the same `current` this compares against. */
async function launchedWithOtherPermissionMode(
  child: OutgrownChildReading['child'],
  current: (() => Promise<AgentChatPermissionMode | null>) | undefined
): Promise<boolean> {
  if (!child || child.phase === 'starting' || child.close || !child.permissionMode || !current) {
    return false
  }
  const mode = await current()
  return mode !== null && mode !== child.permissionMode
}

/** For a caller inside the session's serialize, before it hands the next send to the child. Work
 *  the child still owes keeps it, as it keeps an idle one from the sweep, unless the child was
 *  superseded and can't finish any. A stop that fails leaves the close begun, which the start joins. */
export async function retireOutgrownStructuredAgentSessionChild(
  sessionId: string,
  session: OutgrownChildReading | undefined,
  deps: {
    /** `childWork`: the records, read only for endings the lead has yet to answer. */
    work: StructuredAgentSessionChildWorkReads & {
      childWork: () => readonly AgentChildWorkView[] | undefined
    }
    /** The mode a start of the chat would launch with now. */
    launchPermission?: () => Promise<AgentChatPermissionMode | null>
    /** A selected account differs from what this child launched with. Can refuse an unsafe move. */
    accountChanged?: () => Promise<boolean>
    stopAgent: (sessionId: string) => Promise<void>
    logger: StructuredAgentSessionLogger
  }
): Promise<void> {
  const child = session?.child
  if (!session || !child || child.phase === 'starting' || child.close) {
    return
  }
  const superseded = child.superseded?.() === true
  const keptByWork = (): boolean =>
    !superseded &&
    (structuredAgentSessionChildHasOpenWork(deps.work) ||
      owesWakeUp(session.journal, deps.work.childWork()))
  if (keptByWork()) {
    return
  }
  const outgrown =
    superseded ||
    structuredAgentSessionChildReportedSignedOut(session) ||
    (await launchedWithOtherPermissionMode(child, deps.launchPermission))
  const accountChanged = !outgrown && (await deps.accountChanged?.())
  if (!outgrown && !accountChanged) {
    return
  }
  if (session.child !== child || child.close || keptByWork()) {
    return
  }
  await deps.stopAgent(sessionId).catch((error: unknown) =>
    deps.logger.warn('replacing an outgrown agent failed', {
      scope: 'outgrown-child',
      sessionId,
      error
    })
  )
  if (accountChanged && session.child === child && !child.close) {
    throw new AgentSessionPreSpawnError(new Error('The old chat process could not be retired.'), {
      reason: 'accountSwitchInProgress'
    })
  }
}
