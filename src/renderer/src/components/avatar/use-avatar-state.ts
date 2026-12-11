import { useEffect } from 'react'
import { create } from 'zustand'
import { AVATAR_RUNTIME_CAPABILITY } from '../../../../shared/avatar/avatar-capability'
import {
  AVATAR_LOG_READ_LIMIT_MAX,
  type AvatarLogEntry
} from '../../../../shared/avatar/avatar-types'
import type {
  AvatarAnswerParams,
  AvatarLogResult,
  AvatarRuleConfirmParams,
  AvatarRulesResult,
  AvatarStateResult,
  AvatarThreadResult
} from '../../../../shared/rpc-contract/avatar-params'
import type { RuntimeRpcFailure, RuntimeRpcResponse } from '../../../../shared/runtime-rpc-envelope'
import type { z } from 'zod'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import {
  ensureLocalRuntimeCapabilities,
  subscribeLocalRuntimeCapabilitiesKnown
} from '@/runtime/local-runtime-capabilities'

const LOCAL = { kind: 'local' } as const
export const AVATAR_POLL_MS = 5_000

type AvatarRulesRead =
  | { kind: 'pending' }
  | { kind: 'unsupported' }
  | { kind: 'failed' }
  | { kind: 'ready'; result: AvatarRulesResult }

const RULES_PENDING = { kind: 'pending' } as const
const RULES_UNSUPPORTED = { kind: 'unsupported' } as const
const RULES_FAILED = { kind: 'failed' } as const

/** What the desktop knows about the avatar on this machine's host. */
export type AvatarDesktopData = {
  /** The local host advertises `avatar.v1`. False until it has said so. */
  available: boolean
  state: AvatarStateResult | null
  rules: AvatarRulesRead
  /** The newest entries of `avatar.log`, oldest first. */
  log: AvatarLogEntry[]
  /** The avatar's chat; null while it has none, such as when it is down. */
  thread: AvatarThreadResult | null
}

type AvatarDesktopSnapshot = AvatarDesktopData & { runtimeId: string | null }

const EMPTY: AvatarDesktopSnapshot = {
  runtimeId: null,
  available: false,
  state: null,
  rules: RULES_PENDING,
  log: [],
  thread: null
}

export const useAvatarDesktopStore = create<AvatarDesktopSnapshot>(() => EMPTY)

let stateReaders = 0
let detailReaders = 0
let detailRevision = 0
let timer: ReturnType<typeof setInterval> | null = null
let stopCapabilityWatch: (() => void) | null = null
let inFlight: Promise<void> | null = null

async function readAvatar<T>(
  method: string,
  params: object
): Promise<RuntimeRpcResponse<T> | null> {
  try {
    // SAFETY: T is the registered method's result; retain the local envelope for its runtime ID.
    return (await window.api.runtime.call({ method, params })) as RuntimeRpcResponse<T>
  } catch {
    return null
  }
}

function clearSnapshot(available: boolean, rules: AvatarRulesRead): void {
  useAvatarDesktopStore.setState((current) =>
    current.runtimeId === null && current.available === available && current.rules === rules
      ? current
      : { ...EMPTY, available, rules }
  )
}

function rulesReadFailure(reply: RuntimeRpcFailure | null) {
  const code = reply?.error.code
  if (
    code === 'method_not_found' ||
    code === 'forbidden' ||
    code === 'unauthorized' ||
    code === 'caller_not_allowed'
  ) {
    return RULES_UNSUPPORTED
  }
  const reason = reply?.error.data
  return code === 'unavailable' && record(reason) && reason.reason === 'avatar_disabled'
    ? RULES_UNSUPPORTED
    : RULES_FAILED
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function sameSnapshot(before: unknown, after: unknown): boolean {
  if (Object.is(before, after)) {
    return true
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    return (
      before.length === after.length && before.every((value, i) => sameSnapshot(value, after[i]))
    )
  }
  if (!record(before) || !record(after)) {
    return false
  }
  const keys = Object.keys(before)
  return (
    keys.length === Object.keys(after).length &&
    keys.every((key) => Object.hasOwn(after, key) && sameSnapshot(before[key], after[key]))
  )
}

async function poll(): Promise<void> {
  const capabilities = await ensureLocalRuntimeCapabilities()
  if (capabilities?.includes(AVATAR_RUNTIME_CAPABILITY) !== true) {
    clearSnapshot(false, capabilities === null ? RULES_FAILED : RULES_UNSUPPORTED)
    return
  }
  const reply = await readAvatar<AvatarStateResult>('avatar.state', {})
  if (!reply?.ok) {
    const failure = rulesReadFailure(reply)
    clearSnapshot(failure.kind === 'failed' && useAvatarDesktopStore.getState().available, failure)
    return
  }

  const {
    result: state,
    _meta: { runtimeId }
  } = reply
  const { sessionId, status } = state.session
  const current = useAvatarDesktopStore.getState()
  if (
    detailReaders !== 0 &&
    current.runtimeId !== null &&
    (current.runtimeId !== runtimeId || current.state?.session.sessionId !== sessionId)
  ) {
    clearSnapshot(true, RULES_PENDING)
  }

  const revision = detailRevision
  const readDetails =
    detailReaders === 0
      ? null
      : await Promise.all([
          readAvatar<AvatarRulesResult>('avatar.rules', {}),
          readAvatar<AvatarLogResult>('avatar.log', { limit: AVATAR_LOG_READ_LIMIT_MAX }),
          status === 'down' || !sessionId
            ? null
            : readAvatar<AvatarThreadResult>('avatar.thread', {})
        ])
  const details = revision === detailRevision ? readDetails : null
  if (
    details?.some((part) => part?._meta?.runtimeId != null && part._meta.runtimeId !== runtimeId)
  ) {
    clearSnapshot(true, RULES_PENDING)
    return
  }

  const [rulesRead, logRead, threadRead] = details ?? []
  const log = logRead?.ok ? logRead.result.entries : EMPTY.log
  const thread =
    threadRead?.ok && threadRead.result.sessionId === sessionId ? threadRead.result : null

  useAvatarDesktopStore.setState((current) => {
    const sameOwner =
      current.runtimeId === runtimeId &&
      current.state?.session.sessionId === sessionId &&
      (details === null || sameSnapshot(current.thread, thread))
    let rules: AvatarRulesRead = sameOwner ? current.rules : RULES_PENDING
    if (details !== null) {
      if (!rulesRead?.ok) {
        rules = rulesReadFailure(rulesRead ?? null)
      } else if (rules.kind !== 'ready' || !sameSnapshot(rules.result, rulesRead.result)) {
        rules = { kind: 'ready', result: rulesRead.result }
      }
    }
    if (!sameOwner) {
      return { available: true, runtimeId, state, rules, log, thread }
    }

    const nextState = sameSnapshot(current.state, state) ? current.state : state
    // The owner appends log rows; the bounded sequence of IDs identifies the window.
    const nextLog =
      details === null ||
      (log.length === current.log.length &&
        log.every((entry, i) => entry.id === current.log[i]?.id))
        ? current.log
        : log
    return current.state === nextState && current.rules === rules && current.log === nextLog
      ? current
      : { state: nextState, rules, log: nextLog }
  })
}

/** Reads the avatar again now; concurrent callers share one read. */
export function refreshAvatarState(): Promise<void> {
  inFlight ??= poll().finally(() => {
    inFlight = null
  })
  return inFlight
}

function retain(detail: boolean): () => void {
  stateReaders += 1
  detailReaders += detail ? 1 : 0
  if (timer === null) {
    timer = setInterval(() => void refreshAvatarState(), AVATAR_POLL_MS)
    stopCapabilityWatch = subscribeLocalRuntimeCapabilitiesKnown(() => void refreshAvatarState())
  }
  void refreshAvatarState()
  return () => {
    stateReaders -= 1
    detailReaders -= detail ? 1 : 0
    if (detail && detailReaders === 0) {
      detailRevision += 1
      useAvatarDesktopStore.setState((current) =>
        current.rules === RULES_PENDING ? current : { rules: RULES_PENDING }
      )
    }
    if (stateReaders === 0 && timer !== null) {
      clearInterval(timer)
      timer = null
      stopCapabilityWatch?.()
      stopCapabilityWatch = null
    }
  }
}

/**
 * The avatar's state on this machine's host, polled while any caller is mounted. `detail` also
 * reads its rules, log and chat, which only the pane and the Rules view need.
 */
export function useAvatarState(options: { detail?: boolean } = {}): AvatarDesktopSnapshot {
  const detail = options.detail === true
  useEffect(() => retain(detail), [detail])
  const available = useAvatarDesktopStore((s) => s.available)
  const state = useAvatarDesktopStore((s) => s.state)
  const rules = useAvatarDesktopStore((s) => s.rules)
  const log = useAvatarDesktopStore((s) => s.log)
  const thread = useAvatarDesktopStore((s) => s.thread)
  const runtimeId = useAvatarDesktopStore((s) => s.runtimeId)
  return { available, state, rules, log, thread, runtimeId }
}

/** Whether the local host runs an avatar, without starting a poll of its own. */
export function useAvatarAvailable(): boolean {
  return useAvatarDesktopStore((s) => s.available)
}

async function mutate(method: string, params: object): Promise<void> {
  try {
    await callRuntimeRpc<unknown>(LOCAL, method, params)
  } finally {
    void refreshAvatarState()
  }
}

/** Your answer to one of the avatar's items. Throws the host's refusal. */
export function answerAvatarItem(params: z.input<typeof AvatarAnswerParams>): Promise<void> {
  return mutate('avatar.answer', params)
}

export function confirmAvatarRule(params: z.input<typeof AvatarRuleConfirmParams>): Promise<void> {
  return mutate('avatar.ruleConfirm', params)
}

export function removeAvatarRule(ruleId: string): Promise<void> {
  return mutate('avatar.ruleRemove', { ruleId })
}

/** Turns the avatar on or off; on also restarts one that is down. */
export function setAvatarEnabled(enabled: boolean): Promise<void> {
  return mutate('avatar.setEnabled', { enabled })
}

export function resetAvatarDesktopStoreForTests(data: Partial<AvatarDesktopData> = {}): void {
  useAvatarDesktopStore.setState({ ...EMPTY, ...data })
}
