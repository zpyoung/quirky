import { isPluginApprovalSource } from '../../shared/avatar/avatar-hold-keys'
import {
  AVATAR_ORIGINAL_TEXT_MAX,
  type AvatarLogEntry,
  type InboxBatch
} from '../../shared/avatar/avatar-types'
import { createTimeOrderedId } from '../time-ordered-id'
import { AVATAR_BATCH_ID_PREFIX } from './avatar-inbox'
import type { AvatarStores } from './avatar-stores'

type AvatarItemAnswerDeliveryDeps = {
  stores: Pick<AvatarStores, 'log' | 'inbox'>
  canDeliver(): boolean
  serialized(task: () => Promise<void>): Promise<void>
  steerUserActions(userActions: InboxBatch['userActions']): Promise<boolean>
  wake(batch: InboxBatch): boolean
  warn(message: string, fields: Record<string, unknown>): void
  now(): number
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function deliverItemAnswer(
  deps: AvatarItemAnswerDeliveryDeps,
  entry: AvatarLogEntry,
  itemId: string
): Promise<void> {
  if (!deps.canDeliver()) {
    return
  }
  const item = deps.stores.inbox.get(itemId)
  // the agent already has this answer, and its text is the agent's, so it never reaches a turn
  if (item === null || item.kind === 'permission' || item.kind === 'chat-prompt') {
    return
  }
  const answer = entry.body.answer
  const optionId =
    typeof answer === 'object' && answer !== null && 'optionId' in answer
      ? answer.optionId
      : undefined
  const answerLabel =
    item.resolution?.answerLabel ??
    item.answerOptions?.find((option) => option.id === optionId)?.label
  const update: AvatarLogEntry = {
    ...entry,
    body: {
      ...entry.body,
      method: 'avatar.answer',
      originalText: item.originalText,
      source: item.source,
      hostId: item.hostId,
      state: item.state,
      ...(isPluginApprovalSource(item.source.kind) ? { sourceHasAnswer: true } : {}),
      ...(answerLabel === undefined
        ? {}
        : { answerLabel: answerLabel.slice(0, AVATAR_ORIGINAL_TEXT_MAX) })
    }
  }
  try {
    if (await deps.steerUserActions([update])) {
      return
    }
  } catch (error) {
    deps.warn('an item answer could not reach the running turn', { error: errorText(error) })
  }
  deps.wake({
    batchId: createTimeOrderedId(AVATAR_BATCH_ID_PREFIX, deps.now()),
    items: [],
    userActions: [update],
    openedAt: deps.now()
  })
}

/** Delivers newly recorded item answers to the avatar's turn or next wake; returns the unsubscribe. */
export function watchAvatarItemAnswers(deps: AvatarItemAnswerDeliveryDeps): () => void {
  return deps.stores.log.onAppend((entry) => {
    const { itemId } = entry.body
    if (
      entry.kind === 'user-acted' &&
      typeof itemId === 'string' &&
      entry.body.answer !== undefined
    ) {
      void deps
        .serialized(() => deliverItemAnswer(deps, entry, itemId))
        .catch((error: unknown) =>
          deps.warn('an item answer could not be sent', { error: errorText(error) })
        )
    }
  })
}
