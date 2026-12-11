// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AVATAR_RUNTIME_CAPABILITY } from '../../../../shared/avatar/avatar-capability'
import { avatarRule, avatarState, inboxItem, logEntry } from './avatar.test-fixture'
import {
  refreshAvatarState,
  resetAvatarDesktopStoreForTests,
  useAvatarDesktopStore,
  useAvatarState
} from './use-avatar-state'

const { callRuntimeRpc } = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc }))
vi.mock('@/runtime/local-runtime-capabilities', () => ({
  ensureLocalRuntimeCapabilities: async () => [AVATAR_RUNTIME_CAPABILITY],
  subscribeLocalRuntimeCapabilitiesKnown: () => () => undefined
}))

afterEach(() => {
  callRuntimeRpc.mockReset()
  resetAvatarDesktopStoreForTests()
})

it('leaves the feed unchanged on equal polls, then adopts only changed sections', async () => {
  const items = [inboxItem()]
  const rules = [avatarRule()]
  const entries = [logEntry()]
  callRuntimeRpc.mockImplementation(async (_target: unknown, method: string) => {
    switch (method) {
      case 'avatar.state':
        return avatarState({ items: structuredClone(items) })
      case 'avatar.rules':
        return { rules: structuredClone(rules), workstreamRules: [] }
      case 'avatar.log':
        return { entries: structuredClone(entries) }
      case 'avatar.thread':
        return { sessionId: 'avatar-session', tabId: 'avatar-tab', worktreeId: 'avatar-home' }
      default:
        throw new Error(`Unexpected avatar read: ${method}`)
    }
  })
  const pane = renderHook(() => useAvatarState({ detail: true }))
  try {
    await act(refreshAvatarState)
    const first = useAvatarDesktopStore.getState()
    expect(first.log[0]?.id).toBe('log_1')
    await act(refreshAvatarState)
    expect(useAvatarDesktopStore.getState()).toBe(first)

    items[0] = inboxItem({ state: 'batched' })
    rules[0] = avatarRule({ state: 'removed' })
    await act(refreshAvatarState)
    const changed = useAvatarDesktopStore.getState()
    expect(changed.state?.items[0]?.state).toBe('batched')
    expect(changed.rules?.rules[0]?.state).toBe('removed')
    expect(changed.log).toBe(first.log)
    expect(changed.thread).toBe(first.thread)

    entries[0] = logEntry({ id: 'log_2', seq: 2 })
    await act(refreshAvatarState)
    expect(useAvatarDesktopStore.getState().log[0]?.id).toBe('log_2')
  } finally {
    pane.unmount()
  }
})

it('drops a thread when the owner no longer reports the same exact session', async () => {
  const thread = { sessionId: 'avatar-session', tabId: 'avatar-tab', worktreeId: 'avatar-home' }
  let stateSessionId: string | null = thread.sessionId
  callRuntimeRpc.mockImplementation(async (_target: unknown, method: string) => {
    if (method === 'avatar.state') {
      return avatarState({ session: { sessionId: stateSessionId } })
    }
    if (method === 'avatar.thread') {
      return thread
    }
    throw new Error(`Unsupported fixture RPC: ${method}`)
  })
  const pane = renderHook(() => useAvatarState({ detail: true }))
  try {
    await act(refreshAvatarState)
    expect(useAvatarDesktopStore.getState().thread).toEqual(thread)
    stateSessionId = 'replacement-session'
    await act(refreshAvatarState)
    expect(useAvatarDesktopStore.getState().thread).toBeNull()
    stateSessionId = null
    await act(refreshAvatarState)
    expect(useAvatarDesktopStore.getState().thread).toBeNull()
  } finally {
    pane.unmount()
  }
})
