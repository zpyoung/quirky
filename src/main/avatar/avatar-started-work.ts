import type { AvatarTarget } from '../../shared/avatar/avatar-types'
import type { AgentSessionTurnCompletionEvent } from '../../shared/agent-session-turn-completion-wire'
import type { AutomationRun, AutomationRunStatus } from '../../shared/automations-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import type { AgentJournalStatusItem } from '../../shared/agent-session-journal-types'
import { readAgentSessionFailureFact } from '../../shared/agent-session-failure'
import { AGENT_SESSION_QUIRKY_STOP_PRESENTATION } from '../../shared/agent-session-quirky-stop'
import { isRootAgentJournalItem } from '../../shared/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import { finalReply, turnItems } from '../../shared/agent-journal-turn-reply'
import {
  endAvatarChatReportWait,
  pendingAvatarChatReport,
  pendingAvatarChatReportByHeader
} from './avatar-chat-follow-up'
import { sendOpenedTurn, type AvatarJournalPage } from './avatar-turn-reading'
import { offerToAvatar } from './avatar-offer'
import {
  automationRunOfferInput,
  failedTurnOfferInput,
  finishedTurnOfferInput
} from './avatar-offer-inputs'
import { isAvatarSession } from './avatar-session-identity'
import type { AvatarTargetStore } from './avatar-target-store'

let targets: Pick<AvatarTargetStore, 'findActive'> | null = null

/** Registers this host's target store; null means nothing counts as avatar-started. */
export function setAvatarStartedTargets(next: Pick<AvatarTargetStore, 'findActive'> | null): void {
  targets = next
}

/**
 * True when the target is an active row in `avatar_targets`: the avatar started or steered it and
 * it has not reached a terminal state. A failing read answers false, so a source keeps behaving as
 * it would with no avatar.
 */
export function isAvatarStartedTarget(
  target: Pick<AvatarTarget, 'kind' | 'id' | 'hostId'>
): boolean {
  try {
    return (targets?.findActive(target) ?? null) !== null
  } catch (error) {
    console.warn('[avatar] could not read avatar targets', error)
    return false
  }
}

/**
 * Offers one report for the avatar's awaited message, even when a person adds a follow-up.
 * Failures keep their existing recap and notification path.
 */
export async function offerAvatarTurnCompletion(
  event: AgentSessionTurnCompletionEvent,
  readPage?: (sessionId: string) => Promise<AvatarJournalPage>
): Promise<void> {
  if (event.type !== 'completion') {
    return
  }
  const { sessionId, turnId, scope, outcome, awaitingUser, completedAt } = event.completion
  if (isAvatarSession(sessionId) || (outcome !== 'success' && outcome !== 'failure')) {
    return
  }
  const turn = { sessionId, turnId, workspaceId: scope.workspaceId }
  if (outcome === 'failure') {
    if (
      isAvatarStartedTarget({
        kind: 'worktree',
        id: scope.workspaceId,
        hostId: LOCAL_EXECUTION_HOST_ID
      })
    ) {
      const reason = readPage ? await failedTurnReason(sessionId, turnId, readPage) : null
      offerToAvatar(failedTurnOfferInput({ ...turn, ...(reason === null ? {} : { reason }) }))
    }
    return
  }
  const wait = pendingAvatarChatReport(sessionId)
  if (awaitingUser === true || wait === null || completedAt < wait.requestedAt || !readPage) {
    return
  }
  try {
    const page = await readPage(sessionId)
    if (pendingAvatarChatReport(sessionId) !== wait) {
      return
    }
    const awaited = page.submissions.find(
      (submission) =>
        submission.clientMessageId === wait.messageId ||
        (wait.queuedMessageId !== undefined && submission.queuedMessageId === wait.queuedMessageId)
    )
    const reported = page.items.find((item) => {
      const lifecycle = isRootAgentJournalItem(item) ? readAgentJournalTurn(item.body) : null
      return (
        lifecycle?.turnId === turnId &&
        awaited !== undefined &&
        sendOpenedTurn(lifecycle, awaited.clientMessageId, page.submissions)
      )
    })
    if (reported) {
      endAvatarChatReportWait(wait)
      const reply = finalReply(turnItems(page.items, reported.itemId))
      offerToAvatar(finishedTurnOfferInput({ ...turn, ...(reply === null ? {} : { reply }) }))
    }
  } catch (error) {
    console.warn('[avatar] could not read the awaited chat report', error)
  }
}

/** Whether a status row says why its turn failed: an error, or a usage limit, which is stored as a warning. */
function reportsTurnFailure(body: AgentJournalStatusItem): boolean {
  return (
    (body.tone === 'error' ||
      readAgentSessionFailureFact(body.failure)?.kind === 'usageLimitReached') &&
    body.presentation !== AGENT_SESSION_QUIRKY_STOP_PRESENTATION
  )
}

/**
 * The sentence the chat recorded for why `turnId` failed: the turn's last error row, or for a send
 * refused before any turn, its rejection. Null when the page holds neither or cannot be read.
 */
async function failedTurnReason(
  sessionId: string,
  turnId: string,
  readPage: (sessionId: string) => Promise<AvatarJournalPage>
): Promise<string | null> {
  try {
    const page = await readPage(sessionId)
    const lifecycle = page.items.find(
      (item) => isRootAgentJournalItem(item) && readAgentJournalTurn(item.body)?.turnId === turnId
    )
    if (lifecycle) {
      const failure = turnItems(page.items, lifecycle.itemId).findLast(
        (item) => item.body.kind === 'status' && reportsTurnFailure(item.body)
      )
      return failure?.body.kind === 'status' && failure.body.text.trim() !== ''
        ? failure.body.text
        : null
    }
    const refused = page.submissions.find(
      (submission) =>
        agentJournalSubmissionKey(submission.clientMessageId) === turnId &&
        submission.dispatchState === 'rejected' &&
        submission.rejection !== undefined
    )
    return refused?.reason ?? null
  } catch (error) {
    console.warn('[avatar] could not read why a turn failed', error)
    return null
  }
}

/**
 * Takes a launched chat's own finish ping as its report: ends that wait and offers one finished
 * item scoped to the chat's workspace, so the turn end after it stays quiet. False when no wait of
 * this chat carried the header, which leaves the ping an ordinary message.
 */
export function receiveAvatarChatReport(report: {
  sessionId: string
  workspaceId: string
  messageId: string
  result: string
}): boolean {
  const wait = pendingAvatarChatReportByHeader(report.sessionId, report.messageId)
  if (wait === null) {
    return false
  }
  endAvatarChatReportWait(wait)
  offerToAvatar(
    finishedTurnOfferInput({
      sessionId: report.sessionId,
      turnId: `report-${wait.messageId}`,
      workspaceId: report.workspaceId,
      reply: report.result,
      // the chat pings before its turn ends, so the wake must carry the report it can't yet read
      replyInText: true
    })
  )
  return true
}

/** How a run reads to the avatar once it ends; null while it runs or for a skip that needs nobody. */
export function automationRunOutcome(status: AutomationRunStatus): 'failed' | 'finished' | null {
  switch (status) {
    case 'completed':
      return 'finished'
    case 'dispatch_failed':
    case 'skipped_unavailable':
    case 'skipped_needs_interactive_auth':
      return 'failed'
    case 'pending':
    case 'dispatching':
    case 'dispatched':
    case 'skipped_precheck':
    case 'skipped_missed':
      return null
  }
}

/** Offers the end of a run of an automation the avatar started; other automations are untouched. */
export function offerAvatarAutomationRun(run: AutomationRun): void {
  const outcome = automationRunOutcome(run.status)
  if (
    outcome === null ||
    !isAvatarStartedTarget({
      kind: 'automation',
      id: run.automationId,
      hostId: LOCAL_EXECUTION_HOST_ID
    })
  ) {
    return
  }
  offerToAvatar(
    automationRunOfferInput({
      runId: run.id,
      automationId: run.automationId,
      title: run.title,
      workspaceId: run.workspaceId,
      failed: outcome === 'failed',
      error: run.error
    })
  )
}
