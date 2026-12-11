import { holdKeyOf } from '../../shared/avatar/avatar-hold-keys'
import type { InboxItemInput } from '../../shared/avatar/avatar-types'
import type { Decision } from '../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { decisionOfferInput } from '../avatar/avatar-offer-inputs'
import type { AskedDecision, DecisionAskDeps, DecisionTarget } from './workstream-decision-asks'
import type { DecisionBatches } from './workstream-decision-batches'
import { presentedQuestion } from './workstream-decision-records'
import { askNotificationId } from './workstream-decision-request-ids'
import { sendDecisionNow } from './workstream-decision-send-now'

/** What the decision asks need from the avatar hold on this host. */
export type DecisionAvatarPort = {
  isPresent(): boolean
  offer(input: InboxItemInput): 'held' | 'direct'
  resolve(holdKey: string): void
}

/** Offers a decision passed to you to the avatar; `direct` when no hold takes it, so it goes to you at once. */
function offerDecisionToAvatar(
  avatar: DecisionAvatarPort | undefined,
  workstream: Workstream,
  decision: Decision,
  canMove: boolean,
  delivery: 'avatar' | 'source' = 'avatar'
): 'held' | 'direct' {
  if (avatar === undefined) {
    return 'direct'
  }
  const item = decisionOfferInput({
    workstreamId: workstream.id,
    worktreeId: workstream.home.workspaceKey,
    decision,
    question: presentedQuestion(decision),
    canMove
  })
  return avatar.offer(delivery === 'source' ? { ...item, directNotice: null } : item)
}

export function recordDecisionForSource(
  deps: Pick<DecisionAskDeps, 'avatar' | 'canMove'>,
  workstream: Workstream,
  decision: Decision,
  canMove?: boolean
): 'held' | 'direct' {
  return deps.avatar === undefined
    ? 'direct'
    : offerDecisionToAvatar(
        deps.avatar,
        workstream,
        decision,
        canMove ?? deps.canMove(workstream.id),
        'source'
      )
}

export async function announceDecisionToUser(
  deps: DecisionAskDeps,
  batches: DecisionBatches,
  workstream: Workstream,
  decision: Decision,
  ask: AskedDecision,
  target: DecisionTarget
): Promise<void> {
  if (target === 'orchestrator') {
    if (recordDecisionForSource(deps, workstream, decision) !== 'held') {
      deps.notify({
        notificationId: askNotificationId(ask.askId),
        title: `${workstream.name}: a decision needs you`,
        body: presentedQuestion(decision),
        worktreeId: workstream.home.workspaceKey,
        paneKey: ask.paneKey ?? '',
        surface: 'agent-session'
      })
    }
    return
  }
  const { batchId } = decision
  const canMove = deps.canMove(workstream.id)
  if (batchId === null) {
    if (offerDecisionToAvatar(deps.avatar, workstream, decision, canMove) === 'direct') {
      await sendDecisionNow(deps.workstreams, batches, workstream.id, decision.id)
    }
    return
  }
  recordDecisionForSource(deps, workstream, decision, canMove)
  if (!canMove) {
    await batches.send(workstream.id, batchId)
  }
}

/** A settled decision no longer needs the avatar. */
export function resolveDecisionItem(
  avatar: DecisionAvatarPort | undefined,
  workstreamId: string,
  decisionId: string
): void {
  avatar?.resolve(holdKeyOf({ kind: 'workstream-decision', workstreamId, decisionId }))
}
