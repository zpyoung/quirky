import { z } from 'zod'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/runtime-client-target'
import type { AskAnswers } from '../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskPartial } from '../../../../shared/fork-ask-question-tool/ask-question-schema'
import type { NeedsYouItem } from '../../../../shared/needs-you/needs-you-types'
import {
  needsYouItemSchema,
  type NeedsYouAnswerResult,
  type NeedsYouCancelResult,
  type NeedsYouClearResult,
  type NeedsYouRecentResult,
  type NeedsYouSnapshotResult
} from '../../../../shared/rpc-contract/needs-you-params'
import type { NeedsYouHostRef } from '@/store/slices/needs-you/needs-you-host-state'

function targetOf(host: Pick<NeedsYouHostRef, 'environmentId'>) {
  return runtimeTargetForOwnerEnvironment(host.environmentId)
}

/** The host refused because someone else already ended the item; `item` is how it ended. */
export class NeedsYouAlreadyResolvedError extends Error {
  readonly item: NeedsYouItem | null

  constructor(item: NeedsYouItem | null) {
    super('Someone already answered this.')
    this.name = 'NeedsYouAlreadyResolvedError'
    this.item = item
  }
}

const ErrorData = z.looseObject({ reason: z.string().optional(), item: z.unknown().optional() })

function translateFailure(error: unknown): unknown {
  if (!(error instanceof RuntimeRpcCallError)) {
    return error
  }
  const data = ErrorData.safeParse(error.response.error.data)
  if (!data.success || data.data.reason !== 'item_already_resolved') {
    return error
  }
  const item = needsYouItemSchema.safeParse(data.data.item)
  return new NeedsYouAlreadyResolvedError(item.success ? item.data : null)
}

async function call<T>(host: NeedsYouHostRef, method: string, params: object): Promise<T> {
  try {
    return await callRuntimeRpc<T>(targetOf(host), method, params)
  } catch (error) {
    throw translateFailure(error)
  }
}

/** Your answer to one item, delivered by the host that owns it. Throws `NeedsYouAlreadyResolvedError` for a late one. */
export async function answerNeedsYouItem(
  host: NeedsYouHostRef,
  itemId: string,
  answer: { optionId?: string; text?: string }
): Promise<NeedsYouItem> {
  const result = await call<NeedsYouAnswerResult>(host, 'needsYou.answer', {
    itemId,
    ...answer,
    surface: 'desktop'
  })
  return result.item
}

/** "Cancel at source": withdraws the wait by stopping what raised it. */
export async function cancelNeedsYouItem(host: NeedsYouHostRef, itemId: string): Promise<void> {
  await call<NeedsYouCancelResult>(host, 'needsYou.cancel', { itemId, surface: 'desktop' })
}

export async function clearNeedsYouUpdates(
  host: NeedsYouHostRef,
  target: { itemIds: string[] } | { all: true }
): Promise<number> {
  const params = 'all' in target ? { all: true, surface: 'desktop' } : target
  const result = await call<NeedsYouClearResult>(host, 'needsYou.clear', params)
  return result.cleared
}

export async function readNeedsYouSnapshot(host: NeedsYouHostRef): Promise<NeedsYouItem[]> {
  const result = await call<NeedsYouSnapshotResult>(host, 'needsYou.snapshot', {})
  return parseItems(result.items)
}

export async function readNeedsYouRecent(host: NeedsYouHostRef): Promise<NeedsYouItem[]> {
  const result = await call<NeedsYouRecentResult>(host, 'needsYou.recent', {})
  return parseItems(result.items)
}

function parseItems(items: readonly unknown[]): NeedsYouItem[] {
  return items.flatMap((candidate) => {
    const parsed = needsYouItemSchema.safeParse(candidate)
    return parsed.success ? [parsed.data] : []
  })
}

/** Answers an older host's ask through its own `ask.answer`. Resolves false when it was already closed. */
export async function answerAskOnHost(
  host: NeedsYouHostRef,
  askId: string,
  answers: AskAnswers,
  skipped: string[]
): Promise<boolean> {
  const result = await callRuntimeRpc<{ committed: boolean }>(targetOf(host), 'ask.answer', {
    askId,
    answers,
    skipped
  })
  return result.committed
}

/** Keeps a half-typed answer with the ask, so it survives the card being closed or the window reloading. */
export async function saveAskDraftOnHost(
  host: NeedsYouHostRef,
  askId: string,
  partial: AskPartial
): Promise<void> {
  await callRuntimeRpc<unknown>(targetOf(host), 'ask.updatePartial', { askId, partial })
}

export async function cancelAskOnHost(host: NeedsYouHostRef, askId: string): Promise<void> {
  await callRuntimeRpc<unknown>(targetOf(host), 'ask.cancel', { askId })
}
