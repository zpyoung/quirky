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

// SAFETY: Avatar RPCs are always owned by the local runtime, not the selected workspace.
const LOCAL = { kind: 'local' } as const
export const AVATAR_POLL_MS = 5_000

/** What the desktop knows about the avatar on this machine's host. */
export type AvatarDesktopData = {
  /** The local host advertises `avatar.v1`. False until it has said so. */
  available: boolean
  /** Failed contact is not proof that the runtime exited; pause live actions until a read succeeds. */
  readError?: string | null
  state: AvatarStateResult | null
  rules: AvatarRulesResult | null
  /** The newest entries of `avatar.log`, oldest first. */
  log: AvatarLogEntry[]
  /** The current conversation, retained while that same session is stopped. */
  thread: AvatarThreadResult | null
}

export type AvatarAvailability = 'unavailable' | 'off' | 'starting' | 'stopped' | 'running'

/** Feature availability is separate from the health of its conversation. */
export function avatarAvailability(data: AvatarDesktopData, enabled: boolean): AvatarAvailability {
  if (!data.available) {
    return 'unavailable'
  }
  if (!enabled || data.state?.session.downReason === 'disabled') {
    return 'off'
  }
  if (data.readError) {
    return 'stopped'
  }
  if (data.state === null || data.state.session.status === 'starting') {
    return 'starting'
  }
  return data.state.session.status === 'down' ? 'stopped' : 'running'
}

/** Never attach a cached conversation to a replacement session. Null identity on a stopped
 * older host means it has no new conversation, so the last accessible one can still be read. */
export function retainedAvatarThread(
  state: AvatarStateResult,
  previous: AvatarThreadResult | null,
  fetched: AvatarThreadResult | null
): AvatarThreadResult | null {
  const session = state.session
  const matches = (thread: AvatarThreadResult): boolean =>
    (session.sessionId === null || session.sessionId === thread.sessionId) &&
    (session.tabId === null || session.tabId === thread.tabId) &&
    (session.homeWorkspaceKey === null || session.homeWorkspaceKey === thread.worktreeId)
  if (fetched && matches(fetched)) {
    return fetched
  }
  if (previous && matches(previous)) {
    return previous
  }
  if (session.sessionId && session.tabId && session.homeWorkspaceKey) {
    return {
      sessionId: session.sessionId,
      tabId: session.tabId,
      worktreeId: session.homeWorkspaceKey
    }
  }
  return null
}

type AvatarDesktopStore = AvatarDesktopData & { set: (patch: Partial<AvatarDesktopData>) => void }

const EMPTY: AvatarDesktopData = {
  available: false,
  readError: null,
  state: null,
  rules: null,
  log: [],
  thread: null
}

export const useAvatarDesktopStore = create<AvatarDesktopStore>((set) => ({
  ...EMPTY,
  set: (patch) => set(patch)
}))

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

async function poll(): Promise<void> {
  const capabilities = await ensureLocalRuntimeCapabilities()
  const available = capabilities?.includes(AVATAR_RUNTIME_CAPABILITY) === true
  const store = useAvatarDesktopStore.getState()
  if (capabilities === null) {
    if (store.available) {
      store.set({ readError: 'Avatar connection is unavailable.' })
    }
    return
  }
  if (!available) {
    if (store.available || store.state !== null) {
      store.set(EMPTY)
    }
    return
  }
  let state: AvatarStateResult | null
  try {
    state = await callRuntimeRpc<AvatarStateResult>(LOCAL, 'avatar.state', {})
  } catch (error) {
    if (isNoAvatar(error)) {
      store.set(EMPTY)
    } else {
      const message = error instanceof Error ? error.message : String(error)
      store.set({ available, readError: message || 'Avatar connection is unavailable.' })
    }
    return
  }
  if (detailReaders === 0) {
    store.set({ available, state, readError: null })
    return
  }
  const [rules, log, thread] = await Promise.all([
    readOrNull<AvatarRulesResult>('avatar.rules', {}),
    readOrNull<{ entries: AvatarLogEntry[] }>('avatar.log', { limit: AVATAR_LOG_READ_LIMIT_MAX }),
    state.session.status === 'down'
      ? Promise.resolve(null)
      : readOrNull<AvatarThreadResult>('avatar.thread', {})
  ])
  const current = useAvatarDesktopStore.getState()
  current.set({
    available,
    readError: null,
    state,
    rules: rules ?? current.rules,
    log: log?.entries ?? current.log,
    thread: retainedAvatarThread(state, current.thread, thread)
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
  const readError = useAvatarDesktopStore((s) => s.readError)
  const state = useAvatarDesktopStore((s) => s.state)
  const rules = useAvatarDesktopStore((s) => s.rules)
  const log = useAvatarDesktopStore((s) => s.log)
  const thread = useAvatarDesktopStore((s) => s.thread)
  return { available, readError, state, rules, log, thread }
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
