import type { NeedsYouItem } from '../../../src/shared/needs-you/needs-you-types'
import type { AgentSessionQuestionAnswer } from '../../../src/shared/agent-session-question-answer'
import type { NeedsYouChatPromptSelector } from '../../../src/shared/rpc-contract/needs-you-params'
import { needsYouItemView } from '../../../src/shared/needs-you/needs-you-types'
import { readHostMethodReply } from '../host-screen/host-sidebar-feed-operations'
import type { RpcClient } from '../transport/rpc-client'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { RpcResponse } from '../transport/types'
import {
  needsYouClearResultSchema,
  needsYouItemResultSchema,
  needsYouSnapshotResultSchema,
  readResolvedItemFromError
} from './needs-you-reply-schema'

// A host without the ledger answers method_not_found, or forbidden from an older mobile allowlist;
// either means "older host", never an error.
const snapshotRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'needsYou.snapshot-or-skip',
    method: 'needsYou.snapshot',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('needs-you-snapshot', needsYouSnapshotResultSchema)
  })
)

const answerRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'needsYou.answer-or-skip',
    method: 'needsYou.answer',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('needs-you-answer', needsYouItemResultSchema)
  })
)

const cancelRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'needsYou.cancel-or-skip',
    method: 'needsYou.cancel',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('needs-you-cancel', needsYouItemResultSchema)
  })
)

const clearRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'needsYou.clear-or-skip',
    method: 'needsYou.clear',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('needs-you-clear', needsYouClearResultSchema)
  })
)

export type NeedsYouSnapshotRead =
  | { kind: 'answered'; items: readonly NeedsYouItem[]; hostLabel: string | null }
  | { kind: 'unavailable' }
  | { kind: 'failed' }

/** What a row's answer or cancel did, in the terms the row shows. */
export type NeedsYouActionOutcome =
  | { kind: 'done'; item: NeedsYouItem }
  | { kind: 'already-resolved'; item: NeedsYouItem | null }
  | { kind: 'on-source'; hostId: string | null }
  | { kind: 'unavailable' }
  | { kind: 'failed'; message: string }

export type NeedsYouClearOutcome =
  | { kind: 'cleared' }
  | { kind: 'unavailable' }
  | { kind: 'failed'; message: string }

export type NeedsYouAnswer =
  | { optionId: string }
  | { text: string }
  | { optionId: string; text: string }
  | { answers: AgentSessionQuestionAnswer[] }

const UNREACHABLE_MESSAGE = 'Could not reach the host. Try again.'

function errorData(reply: RpcResponse): Record<string, unknown> {
  if (reply.ok) {
    return {}
  }
  const { data } = reply.error
  return typeof data === 'object' && data !== null ? Object.fromEntries(Object.entries(data)) : {}
}

function failureMessage(reply: RpcResponse): string {
  return !reply.ok && reply.error.message ? reply.error.message : UNREACHABLE_MESSAGE
}

/** The host's open items and its display name; the refetch that follows a stream `gap`. */
export async function readNeedsYouSnapshot(client: RpcClient): Promise<NeedsYouSnapshotRead> {
  try {
    const read = readHostMethodReply(await snapshotRead.request(client, {}), snapshotRead.interpret)
    return read.kind === 'answered'
      ? {
          kind: 'answered',
          items: read.value.items.map(needsYouItemView),
          hostLabel: read.value.hostLabel ?? null
        }
      : read
  } catch {
    return { kind: 'failed' }
  }
}

async function runItemAction(
  send: () => Promise<RpcResponse>,
  interpret: (reply: RpcResponse) => ReturnType<typeof answerRun.interpret>
): Promise<NeedsYouActionOutcome> {
  try {
    const reply = await send()
    const data = errorData(reply)
    if (data.reason === 'item_already_resolved') {
      return { kind: 'already-resolved', item: readResolvedItemFromError(data) }
    }
    if (data.reason === 'item_answer_on_source') {
      return { kind: 'on-source', hostId: typeof data.hostId === 'string' ? data.hostId : null }
    }
    const read = readHostMethodReply(reply, interpret)
    if (read.kind === 'answered') {
      return { kind: 'done', item: needsYouItemView(read.value.item) }
    }
    return read.kind === 'unavailable' ? read : { kind: 'failed', message: failureMessage(reply) }
  } catch {
    return { kind: 'failed', message: UNREACHABLE_MESSAGE }
  }
}

/** Your answer from this phone. A refusal for a late or off-host answer is an outcome, not an error. */
export function answerNeedsYouItem(
  client: RpcClient,
  target: string | NeedsYouChatPromptSelector,
  answer: NeedsYouAnswer
): Promise<NeedsYouActionOutcome> {
  return runItemAction(
    () =>
      answerRun.request(client, {
        ...(typeof target === 'string' ? { itemId: target } : { chatPrompt: target }),
        ...answer,
        surface: 'phone'
      }),
    answerRun.interpret
  )
}

/** The row menu's cancel at source. */
export function cancelNeedsYouItem(
  client: RpcClient,
  itemId: string
): Promise<NeedsYouActionOutcome> {
  return runItemAction(
    () => cancelRun.request(client, { itemId, surface: 'phone' }),
    cancelRun.interpret
  )
}

/** Done on some updates, or Clear all on a host's updates. */
export async function clearNeedsYouUpdates(
  client: RpcClient,
  target: { itemIds: readonly string[] } | { all: true }
): Promise<NeedsYouClearOutcome> {
  try {
    const params =
      'all' in target
        ? { all: true as const, surface: 'phone' as const }
        : { itemIds: [...target.itemIds], surface: 'phone' as const }
    const reply = await clearRun.request(client, params)
    const read = readHostMethodReply(reply, clearRun.interpret)
    if (read.kind === 'answered') {
      return { kind: 'cleared' }
    }
    return read.kind === 'unavailable' ? read : { kind: 'failed', message: failureMessage(reply) }
  } catch {
    return { kind: 'failed', message: UNREACHABLE_MESSAGE }
  }
}
