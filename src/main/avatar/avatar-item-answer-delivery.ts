import { isPluginApprovalSource } from '../../shared/avatar/avatar-hold-keys'
import {
  AVATAR_ORIGINAL_TEXT_MAX,
  type AvatarLogEntry,
  type InboxBatch
} from '../../shared/avatar/avatar-types'
import { createTimeOrderedId } from '../time-ordered-id'
import { AVATAR_BATCH_ID_PREFIX } from './avatar-inbox'
import type { AvatarGateHoldIds } from './avatar-gate-hold-ids'
import { AVATAR_HELD_CALL_METHOD } from './avatar-held-call-reply'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import type { AvatarStores } from './avatar-stores'

type AvatarItemAnswerDeliveryDeps = {
  stores: Pick<AvatarStores, 'log' | 'inbox'>
  ownHolds?: Pick<AvatarGateHoldIds, 'isReleased'>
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
  // its avatar.heldCall outcome carries this answer once the call has run, so it must not arrive twice
  if (
    item.source.kind === 'ask' &&
    item.hostId === AVATAR_LOCAL_HOST_ID &&
    deps.ownHolds?.isReleased(item.source.id) === true
  ) {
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
  await steerOrWake(deps, update)
}

async function steerOrWake(
  deps: AvatarItemAnswerDeliveryDeps,
  entry: AvatarLogEntry
): Promise<void> {
  try {
    if (await deps.steerUserActions([entry])) {
      return
    }
  } catch (error) {
    deps.warn('an item answer could not reach the running turn', { error: errorText(error) })
  }
  deps.wake({
    batchId: createTimeOrderedId(AVATAR_BATCH_ID_PREFIX, deps.now()),
    items: [],
    userActions: [entry],
    openedAt: deps.now()
  })
}

async function deliverHeldCallOutcome(
  deps: AvatarItemAnswerDeliveryDeps,
  entry: AvatarLogEntry
): Promise<void> {
  if (deps.canDeliver()) {
    await steerOrWake(deps, entry)
  }
}

/**
 * Delivers newly recorded item answers, and the outcome of each call that outlived its turn on a
 * card, to the avatar's turn or next wake; returns the unsubscribe.
 */
export function watchAvatarItemAnswers(deps: AvatarItemAnswerDeliveryDeps): () => void {
  return deps.stores.log.onAppend((entry) => {
    const { itemId } = entry.body
    if (entry.kind === 'held' && entry.body.method === AVATAR_HELD_CALL_METHOD) {
      void deps
        .serialized(() => deliverHeldCallOutcome(deps, entry))
        .catch((error: unknown) =>
          deps.warn('a held call outcome could not be sent', { error: errorText(error) })
        )
      return
    }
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
