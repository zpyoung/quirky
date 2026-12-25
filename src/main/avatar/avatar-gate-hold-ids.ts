import { avatarTargetKey, type AvatarTarget } from '../../shared/avatar/avatar-types'
import type { AvatarFloorHoldInput } from './avatar-floor-hold'
import type { AvatarHoldCard, CallFrame } from './avatar-gate-services'

const REMEMBERED_HOLDS = 256

/**
 * The asks the avatar's own gate put up for you, and the target each card was about, if any, held
 * only in this process. An approval grants standing-rule authority only when its ask id is found
 * here with a target, so a row an agent, bot or outsider raised can never grant it, whatever its
 * id, kind or text says.
 */
export class AvatarGateHoldIds {
  private readonly targets = new Map<
    string,
    { targetKey: string | null; approved: boolean; released: boolean }
  >()

  remember(askId: string, targetKey: string | null): void {
    this.targets.delete(askId)
    this.targets.set(askId, { targetKey, approved: false, released: false })
    if (this.targets.size > REMEMBERED_HOLDS) {
      const oldest = this.targets.keys().next()
      if (!oldest.done) {
        this.targets.delete(oldest.value)
      }
    }
  }

  /** The gate saw your yes to this card itself. */
  markApproved(askId: string): void {
    const hold = this.targets.get(askId)
    if (hold !== undefined) {
      hold.approved = true
    }
  }

  /** The call behind this card gave the avatar its turn back; its outcome reaches the avatar itself. */
  markReleased(askId: string): void {
    const hold = this.targets.get(askId)
    if (hold !== undefined) {
      hold.released = true
    }
  }

  /** True only for a card the gate raised whose call was released before it was answered. */
  isReleased(askId: string): boolean {
    return this.targets.get(askId)?.released === true
  }

  /** The `avatarTargetKey` of the card the gate raised under this ask; null without a target or for any other ask. */
  targetKeyOf(askId: string): string | null {
    return this.targets.get(askId)?.targetKey ?? null
  }

  /** As `targetKeyOf`, but only once the gate itself saw you approve the card. */
  approvedTargetKeyOf(askId: string): string | null {
    const hold = this.targets.get(askId)
    return hold?.approved === true ? hold.targetKey : null
  }
}

/**
 * Remembers the card under its ask id when the avatar's own gate raises it, and whether its call
 * was released, and on your yes marks it approved and ties it to the call, so a released call's
 * outcome can carry it. A bot's never is.
 */
export function ownHoldRegistration(
  ownHolds: Pick<AvatarGateHoldIds, 'remember' | 'markApproved' | 'markReleased'> | undefined,
  frame: Pick<CallFrame, 'bot' | 'target' | 'hostId' | 'approvedHoldAskId' | 'heldReply'>,
  card: Pick<AvatarHoldCard, 'worktreeId'>
): Pick<AvatarFloorHoldInput, 'onRegistered' | 'onApproved'> {
  if (ownHolds === undefined || frame.bot !== undefined) {
    return {}
  }
  const target: AvatarTarget | null =
    card.worktreeId === null
      ? frame.target
      : {
          kind: 'worktree',
          id: card.worktreeId,
          hostId: frame.target?.hostId ?? frame.hostId,
          repoId: null
        }
  const targetKey = target === null ? null : avatarTargetKey(target)
  return {
    onRegistered: (askId) => {
      ownHolds.remember(askId, targetKey)
      frame.heldReply?.onRelease(() => ownHolds.markReleased(askId))
    },
    onApproved: (askId) => {
      ownHolds.markApproved(askId)
      frame.approvedHoldAskId = askId
    }
  }
}
