import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import {
  avatarRuleSchema,
  avatarSessionStateSchema,
  inboxItemSchema
} from '../../../src/shared/avatar/avatar-schema'
import type {
  AvatarCoverableKind,
  AvatarRule,
  InboxItem
} from '../../../src/shared/avatar/avatar-types'
import type {
  AvatarStateResult,
  AvatarThreadResult
} from '../../../src/shared/rpc-contract/avatar-params'
import { readHostMethodReply } from '../host-screen/host-sidebar-feed-operations'
import type { RpcClient } from '../transport/rpc-client'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { ConnectionState, RpcResponse } from '../transport/types'
import { recordAvatarCapability } from './avatar-host-store'

export const AVATAR_REFRESH_MS = 15_000

const stateResultSchema = z.looseObject({
  session: avatarSessionStateSchema,
  needsYou: z.number(),
  items: z.array(inboxItemSchema)
})

const threadResultSchema = z.looseObject({
  sessionId: z.string(),
  tabId: z.string(),
  worktreeId: z.string()
})

const rulesResultSchema = z.looseObject({
  rules: z.array(avatarRuleSchema),
  projectScopeNames: z.record(z.string(), z.string()).optional().catch(undefined)
})

// A host without the avatar answers method_not_found, or forbidden from an older mobile allowlist;
// either means "no avatar", never an error.
const avatarStateRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'avatar.state-or-skip',
    method: 'avatar.state',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('avatar-state', stateResultSchema)
  })
)

const avatarThreadRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'avatar.thread-or-skip',
    method: 'avatar.thread',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('avatar-thread', threadResultSchema)
  })
)

const avatarRulesRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'avatar.rules-or-skip',
    method: 'avatar.rules',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('avatar-rules', rulesResultSchema)
  })
)

const avatarAnswerRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'avatar.answer-or-skip',
    method: 'avatar.answer',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('avatar-answer', z.looseObject({ item: inboxItemSchema }))
  })
)

const avatarReopenRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'avatar.reopen-or-skip',
    method: 'avatar.reopen',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('avatar-reopen', z.looseObject({ item: inboxItemSchema }))
  })
)

const avatarRuleConfirmRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'avatar.ruleConfirm-or-skip',
    method: 'avatar.ruleConfirm',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('avatar-rule', z.looseObject({ rule: avatarRuleSchema }))
  })
)

const avatarRuleRemoveRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'avatar.ruleRemove-or-skip',
    method: 'avatar.ruleRemove',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('avatar-rule-removed', z.unknown())
  })
)

/** `loading` until the first read lands; `absent` when the host has no avatar for this phone. */
export type AvatarAvailability = 'loading' | 'absent' | 'ready'

export type AvatarView = {
  availability: AvatarAvailability
  /** The last state read; kept through a failed poll or a dropped connection. */
  state: AvatarStateResult | null
  /** Where the avatar's chat lives, or null while it has none. */
  thread: AvatarThreadResult | null
  refresh: () => void
}

export type AvatarAnswerOutcome =
  | { kind: 'answered'; item: InboxItem }
  | { kind: 'on-source'; hostId: string }
  | { kind: 'unavailable' }
  | { kind: 'failed'; message: string | null }

export type AvatarRuleWrite = { kind: 'done' } | { kind: 'unavailable' } | { kind: 'failed' }

type HostAvatarRead = {
  hostId: string | null
  availability: AvatarAvailability
  state: AvatarStateResult | null
  thread: AvatarThreadResult | null
}

function emptyRead(hostId: string | null): HostAvatarRead {
  return { hostId, availability: 'loading', state: null, thread: null }
}

function errorData(reply: RpcResponse): Record<string, unknown> {
  if (reply.ok) {
    return {}
  }
  const { data } = reply.error
  return typeof data === 'object' && data !== null ? Object.fromEntries(Object.entries(data)) : {}
}

/**
 * The avatar on one paired host: its state polled every 15 s while connected, and its chat's
 * location. A host that refuses `avatar.state` is recorded as having no avatar.
 */
export function useAvatar(args: {
  hostId: string | null
  client: RpcClient | null
  connState: ConnectionState
}): AvatarView {
  const { hostId, client, connState } = args
  // keyed by host so a switch to another host never shows the last host's avatar
  const [read, setRead] = useState<HostAvatarRead>(() => emptyRead(hostId))
  const [tick, setTick] = useState(0)
  const current = read.hostId === hostId ? read : emptyRead(hostId)
  const threadSessionRef = useRef<string | null>(null)
  threadSessionRef.current = current.thread?.sessionId ?? null

  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let stopped = false
    const update = (patch: Partial<Omit<HostAvatarRead, 'hostId'>>): void =>
      setRead((previous) => ({
        ...(previous.hostId === hostId ? previous : emptyRead(hostId)),
        ...patch
      }))
    const refresh = async (): Promise<void> => {
      const stateRead = readHostMethodReply(
        await avatarStateRead.request(client, {}),
        avatarStateRead.interpret
      )
      if (stopped) {
        return
      }
      if (stateRead.kind === 'unavailable') {
        update({ availability: 'absent', thread: null })
        if (hostId) {
          recordAvatarCapability(hostId, false)
        }
        return
      }
      if (stateRead.kind !== 'answered') {
        return
      }
      const { sessionId, status } = stateRead.value.session
      if (sessionId === null || status === 'down') {
        update({ state: stateRead.value, availability: 'ready', thread: null })
        return
      }
      update({ state: stateRead.value, availability: 'ready' })
      if (threadSessionRef.current === sessionId) {
        return
      }
      const located = readHostMethodReply(
        await avatarThreadRead.request(client, {}),
        avatarThreadRead.interpret
      )
      if (!stopped && located.kind === 'answered' && located.value.sessionId === sessionId) {
        setRead((previous) =>
          previous.hostId === hostId && previous.state?.session.sessionId === sessionId
            ? { ...previous, thread: located.value }
            : previous
        )
      }
    }
    const run = (): void => void refresh().catch(() => {})
    run()
    const timer = setInterval(run, AVATAR_REFRESH_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [client, connState, hostId, tick])

  const refresh = useCallback(() => setTick((value) => value + 1), [])
  return {
    availability: current.availability,
    state: current.state,
    thread: current.thread?.sessionId === current.state?.session.sessionId ? current.thread : null,
    refresh
  }
}

/** Your answer to an item; a remote decision, escalation or approval is answered on its own host. */
export async function answerAvatarItem(
  client: RpcClient,
  params: { itemId: string; optionId?: string; text?: string }
): Promise<AvatarAnswerOutcome> {
  try {
    const reply = await avatarAnswerRun.request(client, params)
    const data = errorData(reply)
    if (data.reason === 'item_answer_on_source' && typeof data.hostId === 'string') {
      return { kind: 'on-source', hostId: data.hostId }
    }
    const read = readHostMethodReply(reply, avatarAnswerRun.interpret)
    if (read.kind === 'answered') {
      return { kind: 'answered', item: read.value.item }
    }
    if (read.kind === 'unavailable') {
      return read
    }
    return { kind: 'failed', message: reply.ok ? null : reply.error.message }
  } catch {
    return { kind: 'failed', message: null }
  }
}

export type AvatarRulesRead =
  | {
      kind: 'answered'
      rules: readonly AvatarRule[]
      projectScopeNames?: Readonly<Record<string, string>>
    }
  | { kind: 'unavailable' }
  | { kind: 'failed' }

/** The avatar's own rules, proposed and active. */
export async function readAvatarRules(client: RpcClient): Promise<AvatarRulesRead> {
  try {
    const read = readHostMethodReply(
      await avatarRulesRead.request(client, {}),
      avatarRulesRead.interpret
    )
    return read.kind === 'answered'
      ? {
          kind: 'answered',
          rules: read.value.rules,
          projectScopeNames: read.value.projectScopeNames
        }
      : read
  } catch {
    return { kind: 'failed' }
  }
}

async function writeRule(
  send: () => Promise<RpcResponse>,
  interpret: (reply: RpcResponse) => { accepted: true; value: unknown } | { accepted: false }
): Promise<AvatarRuleWrite> {
  try {
    const read = readHostMethodReply(await send(), interpret)
    return read.kind === 'answered' ? { kind: 'done' } : read
  } catch {
    return { kind: 'failed' }
  }
}

/** Makes a rule the avatar proposed one it may rely on. */
export function confirmAvatarRule(
  client: RpcClient,
  ruleId: string,
  coversKinds?: AvatarCoverableKind[]
): Promise<AvatarRuleWrite> {
  return writeRule(
    () =>
      avatarRuleConfirmRun.request(client, {
        ruleId,
        ...(coversKinds === undefined ? {} : { coversKinds })
      }),
    avatarRuleConfirmRun.interpret
  )
}

export function removeAvatarRule(client: RpcClient, ruleId: string): Promise<AvatarRuleWrite> {
  return writeRule(
    () => avatarRuleRemoveRun.request(client, { ruleId }),
    avatarRuleRemoveRun.interpret
  )
}

export function reopenAvatarItem(client: RpcClient, itemId: string): Promise<AvatarRuleWrite> {
  return writeRule(() => avatarReopenRun.request(client, { itemId }), avatarReopenRun.interpret)
}
