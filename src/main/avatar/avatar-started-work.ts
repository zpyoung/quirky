import type { AvatarTarget } from '../../shared/avatar/avatar-types'
import type { AgentSessionTurnCompletionEvent } from '../../shared/agent-session-turn-completion-wire'
import type { AutomationRun, AutomationRunStatus } from '../../shared/automations-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { getAvatarHold } from './avatar-hold'
import { offerToAvatar } from './avatar-offer'
import { automationRunOfferInput, failedTurnOfferInput } from './avatar-offer-inputs'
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
    if (targets?.findActive(target) != null) {
      return true
    }
    if (target.hostId !== LOCAL_EXECUTION_HOST_ID) {
      return false
    }
    return (
      getAvatarHold()
        ?.liveLease()
        ?.trackedWork?.some(({ kind, id }) => kind === target.kind && id === target.id) === true
    )
  } catch (error) {
    console.warn('[avatar] could not read avatar targets', error)
    return false
  }
}

/**
 * Records a failed turn of a session working in a worktree the avatar started, for its recap.
 * Never held: the turn's own notification still fires.
 */
export function offerFailedAvatarTurn(event: AgentSessionTurnCompletionEvent): void {
  if (event.type !== 'completion' || event.completion.outcome !== 'failure') {
    return
  }
  const { sessionId, turnId, scope } = event.completion
  if (
    isAvatarStartedTarget({
      kind: 'worktree',
      id: scope.workspaceId,
      hostId: LOCAL_EXECUTION_HOST_ID
    })
  ) {
    offerToAvatar(failedTurnOfferInput({ sessionId, turnId, workspaceId: scope.workspaceId }))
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
