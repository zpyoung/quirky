import { holdKeyOf } from '../../shared/avatar/avatar-hold-keys'
import type { InboxItemInput } from '../../shared/avatar/avatar-types'
import type { Decision } from '../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { decisionOfferInput } from '../avatar/avatar-offer-inputs'
import { presentedQuestion } from './workstream-decision-records'

/** What the decision asks need from the avatar hold on this host. */
export type DecisionAvatarPort = {
  isPresent(): boolean
  offer(input: InboxItemInput): 'held' | 'direct'
  resolve(holdKey: string): void
}

/** Offers a decision passed to you to the avatar; `direct` when no hold takes it, so it goes to you at once. */
export function offerDecisionToAvatar(
  avatar: DecisionAvatarPort | undefined,
  workstream: Workstream,
  decision: Decision,
  canMove: boolean
): 'held' | 'direct' {
  return (
    avatar?.offer(
      decisionOfferInput({
        workstreamId: workstream.id,
        worktreeId: workstream.home.workspaceKey,
        decision,
        question: presentedQuestion(decision),
        canMove
      })
    ) ?? 'direct'
  )
}

/** A settled decision no longer needs the avatar. */
export function resolveDecisionItem(
  avatar: DecisionAvatarPort | undefined,
  workstreamId: string,
  decisionId: string
): void {
  avatar?.resolve(holdKeyOf({ kind: 'workstream-decision', workstreamId, decisionId }))
}
