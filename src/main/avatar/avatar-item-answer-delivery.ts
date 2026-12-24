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
  /** Whether the avatar setting is on; answers given while it is off are never kept. */
  enabled(): boolean
  serialized(task: () => Promise<void>): Promise<void>
  steerUserActions(userActions: InboxBatch['userActions']): Promise<boolean>
  queueUserAction(entry: AvatarLogEntry): void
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
  const item = deps.stores.inbox.get(itemId)
  if (item === null) {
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
      ...(answerLabel === undefined
        ? {}
        : { answerLabel: answerLabel.slice(0, AVATAR_ORIGINAL_TEXT_MAX) })
    }
  }
  if (item.kind === 'permission' || item.kind === 'chat-prompt') {
    if (deps.enabled()) {
      deps.queueUserAction(update)
    }
    return
  }
  if (!deps.canDeliver()) {
    return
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
