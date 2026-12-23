import type { AvatarTarget } from '../../shared/avatar/avatar-types'
import type { AgentSessionTurnCompletionEvent } from '../../shared/agent-session-turn-completion-wire'
import type { AutomationRun, AutomationRunStatus } from '../../shared/automations-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { isRootAgentJournalItem } from '../../shared/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import { endAvatarChatReportWait, pendingAvatarChatReport } from './avatar-chat-follow-up'
import { personSentTurn, sendOpenedTurn, type AvatarJournalPage } from './avatar-turn-reading'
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
 * Offers one report for the message the avatar is waiting on, unless a person took the chat over.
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
      offerToAvatar(failedTurnOfferInput(turn))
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
    const takenOver = page.submissions.some(
      (submission) =>
        submission !== awaited &&
        submission.submittedAt >= wait.requestedAt &&
        personSentTurn(page, {}, submission.clientMessageId)
    )
    if (takenOver) {
      endAvatarChatReportWait(wait)
      return
    }
    const reported = page.items.some((item) => {
      const lifecycle = isRootAgentJournalItem(item) ? readAgentJournalTurn(item.body) : null
      return (
        lifecycle?.turnId === turnId &&
        awaited !== undefined &&
        sendOpenedTurn(lifecycle, awaited.clientMessageId, page.submissions)
      )
    })
    if (reported) {
      endAvatarChatReportWait(wait)
      offerToAvatar(finishedTurnOfferInput(turn))
    }
  } catch (error) {
    console.warn('[avatar] could not read the awaited chat report', error)
  }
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
