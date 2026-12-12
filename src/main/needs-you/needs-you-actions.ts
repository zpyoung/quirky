import { z } from 'zod'
import { parseHoldKey } from '../../shared/avatar/avatar-hold-keys'
import {
  AVATAR_UNSETTLEABLE_KINDS,
  type InboxItem,
  type InboxItemKind
} from '../../shared/avatar/avatar-types'
import {
  CHAT_PROMPT_APPROVAL_SOURCE_KIND,
  CHAT_PROMPT_QUESTION_SOURCE_KIND,
  type NeedsYouItem
} from '../../shared/needs-you/needs-you-types'
import {
  AvatarItemActionError,
  decisionValue,
  type AvatarItemActionRunner,
  type AvatarItemAnswer
} from '../avatar/avatar-item-actions'
import { isLocalAvatarHost } from '../avatar/avatar-rpc-port'
import { cancelChatSession } from './needs-you-chat-cancel'

/**
 * Why an answer to this item may not run from here, or null when it may: a remote item of your
 * unsettleable kinds is answered on its host, a terminal permission prompt in its pane, and a
 * chat prompt in its chat (Needs you's chat path answers those itself, never through settlement).
 */
export function sourceOnlyAnswer(item: { kind: InboxItemKind; hostId: string }): {
  message: string
  data: { hostId?: string; reason?: string }
} | null {
  if (
    !isLocalAvatarHost(item.hostId) &&
    AVATAR_UNSETTLEABLE_KINDS.some((kind) => kind === item.kind)
  ) {
    return {
      message: 'Answer this on the host it came from.',
      data: { hostId: item.hostId }
    }
  }
  if (item.kind === 'permission') {
    return {
      message: 'Answer this in its terminal.',
      data: { reason: 'answered-in-terminal' }
    }
  }
  if (item.kind === 'chat-prompt') {
    return { message: 'Answer this in its chat.', data: { reason: 'answered-in-chat' } }
  }
  return null
}

type CancelAction = 'ask' | 'loop' | 'terminal' | 'chat'

/** What "cancel at source" does for each kind; kinds absent from the table can only be answered or opened. */
const CANCEL_ACTION_BY_KIND: Partial<Record<InboxItemKind, CancelAction>> = {
  ask: 'ask',
  approval: 'ask',
  'workstream-escalation': 'ask',
  'loop-needs-you': 'loop',
  'loop-paused': 'loop',
  'loop-cap': 'loop',
  permission: 'terminal',
  'chat-prompt': 'chat'
}

/** True when the row menu offers to cancel this item at its source. */
export function isCancellable(item: Pick<InboxItem, 'kind'>): boolean {
  return CANCEL_ACTION_BY_KIND[item.kind] !== undefined
}

function fail(reason: string, message: string): never {
  throw new AvatarItemActionError(reason, message)
}

function unrecognized(item: InboxItem): never {
  return fail('unknown-hold-key', `Unrecognized hold key ${item.holdKey}`)
}

const RESOLVED_PANE = z.looseObject({ terminal: z.looseObject({ handle: z.string().min(1) }) })

/**
 * Cancels the wait at its source, as you: the ask is cancelled, the loop stopped, the agent
 * interrupted in its pane, or the chat stopped. The caller's `run` carries your identity, so the
 * ask methods' user-only guards apply. Returns what ran; throws `AvatarItemActionError` when the
 * kind has no cancel action or the source is already gone.
 */
export async function runCancelAction(
  run: AvatarItemActionRunner,
  item: InboxItem
): Promise<string[]> {
  const key = parseHoldKey(item.holdKey)
  switch (CANCEL_ACTION_BY_KIND[item.kind]) {
    case 'ask': {
      if (
        key?.kind !== 'ask' &&
        key?.kind !== 'approval' &&
        key?.kind !== 'workstream-escalation'
      ) {
        return unrecognized(item)
      }
      await run(item.hostId, 'ask.cancel', { askId: key.askId })
      return ['ask.cancel']
    }
    case 'loop': {
      if (key?.kind !== 'loop') {
        return unrecognized(item)
      }
      await run(item.hostId, 'loops:stop', { loopId: key.loopId, mode: 'after-iteration' })
      return ['loops:stop']
    }
    case 'terminal': {
      const paneKey = item.origin?.paneKey ?? (key?.kind === 'permission' ? key.paneKey : null)
      if (paneKey === null) {
        return unrecognized(item)
      }
      const pane = RESOLVED_PANE.safeParse(
        await run(item.hostId, 'terminal.resolvePane', {
          paneKey,
          ...(item.source.worktreeId === undefined ? {} : { worktreeId: item.source.worktreeId })
        })
      )
      if (!pane.success) {
        return fail('terminal-gone', 'That agent is no longer running.')
      }
      await run(item.hostId, 'terminal.send', {
        terminal: pane.data.terminal.handle,
        interrupt: true
      })
      return ['terminal.send interrupt']
    }
    case 'chat': {
      if (key?.kind !== 'chat-prompt') {
        return unrecognized(item)
      }
      const nativeKind =
        item.source.kind === CHAT_PROMPT_APPROVAL_SOURCE_KIND
          ? 'approval'
          : item.source.kind === CHAT_PROMPT_QUESTION_SOURCE_KIND
            ? 'question'
            : null
      const stamp = item.source.chatPrompt
      if (nativeKind && !stamp) {
        return fail('prompt-gone', 'Open the chat to stop it.')
      }
      await cancelChatSession(
        run,
        item.hostId,
        key.sessionId,
        nativeKind && stamp ? { itemId: key.promptId, kind: nativeKind, ...stamp } : undefined
      )
      return ['agentSession.cancel']
    }
    case undefined:
      return fail('not-cancellable', 'This item has nothing to cancel at its source.')
  }
}

/** What the Recent list prints as the answer: the option's label, else the words you typed. */
export function answerLabelFor(
  item: Pick<NeedsYouItem, 'answerOptions' | 'answerShape'>,
  answer: AvatarItemAnswer
): string | undefined {
  const option = item.answerOptions?.find((candidate) => candidate.id === answer.optionId)
  if (option !== undefined) {
    return option.label
  }
  if (item.answerShape === 'approve-reject' || item.answerShape === 'allow-deny') {
    const approved = decisionValue(answer)
    if (approved !== null) {
      const verb =
        item.answerShape === 'allow-deny' ? ['Allowed', 'Denied'] : ['Approved', 'Rejected']
      return verb[approved ? 0 : 1]
    }
  }
  return answer.text ?? answer.optionId
}
