// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_RUNTIME_CAPABILITY } from '../../../../shared/avatar/avatar-capability'
import type { AvatarStateResult } from '../../../../shared/rpc-contract/avatar-params'
import { avatarState } from './avatar.test-fixture'

const mocks = vi.hoisted(() => ({
  call: vi.fn<(target: unknown, method: string, params: object) => Promise<unknown>>(),
  capabilities: vi.fn<() => Promise<string[] | null>>()
}))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.call }))
vi.mock('@/runtime/local-runtime-capabilities', () => ({
  ensureLocalRuntimeCapabilities: mocks.capabilities,
  subscribeLocalRuntimeCapabilitiesKnown: () => () => {}
}))

import {
  avatarAvailability,
  refreshAvatarState,
  resetAvatarDesktopStoreForTests,
  retainedAvatarThread,
  useAvatarDesktopStore,
  useAvatarState
} from './use-avatar-state'

const thread = {
  sessionId: 'avatar-session',
  tabId: 'avatar-tab',
  worktreeId: 'folder:avatar-home'
}

beforeEach(() => {
  mocks.call.mockReset()
  mocks.capabilities.mockResolvedValue([AVATAR_RUNTIME_CAPABILITY])
  resetAvatarDesktopStoreForTests()
})
afterEach(cleanup)

describe('Avatar availability and history', () => {
  it('distinguishes unsupported, disabled, starting, stopped and live sessions', () => {
    const data = { available: true, state: null, rules: null, log: [], thread: null }
    expect(avatarAvailability({ ...data, available: false }, true)).toBe('unavailable')
    expect(avatarAvailability(data, false)).toBe('off')
    expect(avatarAvailability(data, true)).toBe('starting')
    expect(
      avatarAvailability({ ...data, state: avatarState({ session: { status: 'starting' } }) }, true)
    ).toBe('starting')
    expect(
      avatarAvailability(
        { ...data, state: avatarState({ session: { status: 'down', downReason: 'crashed' } }) },
        true
      )
    ).toBe('stopped')
    expect(
      avatarAvailability(
        { ...data, state: avatarState({ session: { status: 'down', downReason: 'disabled' } }) },
        true
      )
    ).toBe('off')
    expect(avatarAvailability({ ...data, state: avatarState() }, true)).toBe('running')
  })

  it('retains only the same conversation, or recovers its identity from state on a cold stopped mount', () => {
    const stopped = avatarState({ session: { status: 'down', downReason: 'crashed' } })
    expect(retainedAvatarThread(stopped, thread, null)).toBe(thread)
    expect(retainedAvatarThread(stopped, null, null)).toEqual(thread)
    const replacement = avatarState({ session: { sessionId: 'new-session', tabId: 'new-tab' } })
    expect(retainedAvatarThread(replacement, thread, null)).toEqual({
      ...thread,
      sessionId: 'new-session',
      tabId: 'new-tab'
    })
    expect(retainedAvatarThread(replacement, null, thread)?.sessionId).toBe('new-session')
    expect(
      retainedAvatarThread(
        avatarState({
          session: { status: 'down', sessionId: null, tabId: null, homeWorkspaceKey: null }
        }),
        thread,
        null
      )
    ).toBe(thread)
  })

  it('preserves available history and pauses sending when runtime contact fails, then recovers on a successful read', async () => {
    resetAvatarDesktopStoreForTests({ available: true, state: avatarState(), thread })
    mocks.call.mockRejectedValue(new Error('Connection dropped'))
    await refreshAvatarState()
    const disconnected = useAvatarDesktopStore.getState()
    expect(disconnected.thread).toBe(thread)
    expect(disconnected.readError).toBe('Connection dropped')
    expect(avatarAvailability(disconnected, true)).toBe('stopped')
    mocks.capabilities.mockResolvedValue(null)
    await refreshAvatarState()
    expect(useAvatarDesktopStore.getState().thread).toBe(thread)
    expect(useAvatarDesktopStore.getState().available).toBe(true)
    mocks.capabilities.mockResolvedValue([AVATAR_RUNTIME_CAPABILITY])
    mocks.call.mockResolvedValue(avatarState())
    await refreshAvatarState()
    expect(useAvatarDesktopStore.getState().readError).toBeNull()
    expect(avatarAvailability(useAvatarDesktopStore.getState(), true)).toBe('running')
  })

  it('keeps stopped history across polls without asking the runtime to start a thread', async () => {
    let state: AvatarStateResult = avatarState()
    mocks.call.mockImplementation(async (_target, method) => {
      if (method === 'avatar.state') {
        return state
      }
      if (method === 'avatar.thread') {
        return thread
      }
      if (method === 'avatar.rules') {
        return { rules: [], workstreamRules: [] }
      }
      if (method === 'avatar.log') {
        return { entries: [] }
      }
      throw new Error(`Unexpected RPC: ${method}`)
    })
    const hook = renderHook(() => useAvatarState({ detail: true }))
    await waitFor(() => expect(hook.result.current.thread).toEqual(thread))
    mocks.call.mockClear()
    state = avatarState({ session: { status: 'down', downReason: 'crashed' } })
    await act(() => refreshAvatarState())
    expect(hook.result.current.state?.session.status).toBe('down')
    expect(hook.result.current.thread).toEqual(thread)
    expect(mocks.call.mock.calls.map((call) => call[1])).toEqual([
      'avatar.state',
      'avatar.rules',
      'avatar.log'
    ])

    state = avatarState({ session: { sessionId: 'recovered', tabId: 'recovered-tab' } })
    await act(() => refreshAvatarState())
    expect(useAvatarDesktopStore.getState().thread).toEqual({
      ...thread,
      sessionId: 'recovered',
      tabId: 'recovered-tab'
    })
  })
})
