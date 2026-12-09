import { holdKeyOf } from '../../shared/avatar/avatar-hold-keys'
import {
  avatarTargetKey,
  type AvatarTarget,
  type InboxItemInput
} from '../../shared/avatar/avatar-types'
import { describeItemOrigin } from '../needs-you/sources/item-origin'

/**
 * The Needs you row for a worker a deleted bot left running: an informational update you dismiss
 * once you've decided whether to stop it. Its own hold-key kind, so no other source acts on it.
 */
export function botOrphanInput(
  bot: { id: string; name: string },
  target: AvatarTarget
): InboxItemInput {
  const text = `${bot.name} was deleted, and the ${target.kind} it started (${target.id}) is still running. Stop it if you don't need it.`
  const worktreeId = target.kind === 'worktree' ? target.id : null
  return {
    kind: 'failed',
    source: { kind: 'bot', id: bot.id, ...(worktreeId === null ? {} : { worktreeId }) },
    originalText: text,
    floor: null,
    blocked: false,
    informational: true,
    holdKey: holdKeyOf({ kind: 'bot-orphan', botId: bot.id, targetKey: avatarTargetKey(target) }),
    directNotice: null,
    origin: describeItemOrigin({ worktreeId, agentLabel: bot.name }),
    title: `${bot.name} left a ${target.kind} running`
  }
}
