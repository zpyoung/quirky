import { useEffect } from 'react'
import { create } from 'zustand'
import { AVATAR_RUNTIME_CAPABILITY } from '../../../../shared/avatar/avatar-capability'
import {
  AVATAR_LOG_READ_LIMIT_MAX,
  type AvatarLogEntry
} from '../../../../shared/avatar/avatar-types'
import type {
  AvatarAnswerParams,
  AvatarRuleConfirmParams,
  AvatarRulesResult,
  AvatarStateResult,
  AvatarThreadResult
} from '../../../../shared/rpc-contract/avatar-params'
import type { z } from 'zod'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import {
  ensureLocalRuntimeCapabilities,
  subscribeLocalRuntimeCapabilitiesKnown
} from '@/runtime/local-runtime-capabilities'

const LOCAL = { kind: 'local' } as const
export const AVATAR_POLL_MS = 5_000

/** What the desktop knows about the avatar on this machine's host. */
export type AvatarDesktopData = {
  /** The local host advertises `avatar.v1`. False until it has said so. */
  available: boolean
  state: AvatarStateResult | null
  rules: AvatarRulesResult | null
  /** The newest entries of `avatar.log`, oldest first. */
  log: AvatarLogEntry[]
  /** The avatar's chat; null while it has none, such as when it is down. */
  thread: AvatarThreadResult | null
}

const EMPTY: AvatarDesktopData = {
  available: false,
  state: null,
  rules: null,
  log: [],
  thread: null
}

export const useAvatarDesktopStore = create<AvatarDesktopData>(() => EMPTY)

let stateReaders = 0
let detailReaders = 0
let timer: ReturnType<typeof setInterval> | null = null
let stopCapabilityWatch: (() => void) | null = null
let inFlight: Promise<void> | null = null

function isNoAvatar(error: unknown): boolean {
  return (
    error instanceof RuntimeRpcCallError &&
    (error.code === 'method_not_found' || error.code === 'forbidden')
  )
}

async function readOrNull<T>(method: string, params: object): Promise<T | null> {
  try {
    return await callRuntimeRpc<T>(LOCAL, method, params)
  } catch {
    return null
  }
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
  const available = capabilities?.includes(AVATAR_RUNTIME_CAPABILITY) === true
  if (!available) {
    const store = useAvatarDesktopStore.getState()
    if (store.available || store.state !== null) {
      useAvatarDesktopStore.setState(EMPTY)
    }
    return
  }
  let state: AvatarStateResult | null
  try {
    state = await callRuntimeRpc<AvatarStateResult>(LOCAL, 'avatar.state', {})
  } catch (error) {
    if (isNoAvatar(error)) {
      useAvatarDesktopStore.setState(EMPTY)
    }
    return
  }
  if (detailReaders === 0) {
    useAvatarDesktopStore.setState((current) =>
      current.available && sameSnapshot(current.state, state) ? current : { available, state }
    )
    return
  }
  const [rules, log, located] = await Promise.all([
    readOrNull<AvatarRulesResult>('avatar.rules', {}),
    readOrNull<{ entries: AvatarLogEntry[] }>('avatar.log', { limit: AVATAR_LOG_READ_LIMIT_MAX }),
    state.session.status === 'down' || !state.session.sessionId
      ? Promise.resolve(null)
      : readOrNull<AvatarThreadResult>('avatar.thread', {})
  ])
  const thread = located?.sessionId === state.session.sessionId ? located : null
  useAvatarDesktopStore.setState((current) => {
    const nextState = sameSnapshot(current.state, state) ? current.state : state
    const nextRules = rules === null || sameSnapshot(current.rules, rules) ? current.rules : rules
    // Log rows are append-only. IDs suffice without comparing or serializing their bodies.
    const entries = log?.entries
    const nextLog =
      entries === undefined ||
      (entries.length === current.log.length &&
        entries.every((entry, i) => entry.id === current.log[i]?.id))
        ? current.log
        : entries
    const nextThread = sameSnapshot(current.thread, thread) ? current.thread : thread
    return current.available &&
      current.state === nextState &&
      current.rules === nextRules &&
      current.log === nextLog &&
      current.thread === nextThread
      ? current
      : { available, state: nextState, rules: nextRules, log: nextLog, thread: nextThread }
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
export function useAvatarState(options: { detail?: boolean } = {}): AvatarDesktopData {
  const detail = options.detail === true
  useEffect(() => retain(detail), [detail])
  const available = useAvatarDesktopStore((s) => s.available)
  const state = useAvatarDesktopStore((s) => s.state)
  const rules = useAvatarDesktopStore((s) => s.rules)
  const log = useAvatarDesktopStore((s) => s.log)
  const thread = useAvatarDesktopStore((s) => s.thread)
  return { available, state, rules, log, thread }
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
