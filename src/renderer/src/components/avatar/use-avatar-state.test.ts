// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AVATAR_RUNTIME_CAPABILITY } from '../../../../shared/avatar/avatar-capability'
import type { RuntimeRpcResponse } from '../../../../shared/runtime-rpc-envelope'
import { avatarRule, avatarState, inboxItem, logEntry } from './avatar.test-fixture'
import {
  refreshAvatarState,
  resetAvatarDesktopStoreForTests,
  useAvatarDesktopStore,
  useAvatarState
} from './use-avatar-state'

vi.mock('@/runtime/local-runtime-capabilities', () => ({
  ensureLocalRuntimeCapabilities: async () => [AVATAR_RUNTIME_CAPABILITY],
  subscribeLocalRuntimeCapabilitiesKnown: () => () => undefined
}))

function success(result: unknown, runtimeId = 'runtime-1'): RuntimeRpcResponse<unknown> {
  return { id: 'reply', ok: true, result, _meta: { runtimeId } }
}

function refused(code: string): RuntimeRpcResponse<never> {
  return { id: 'reply', ok: false, error: { code, message: code } }
}

function serve(read: (method: string) => RuntimeRpcResponse<unknown>): void {
  vi.stubGlobal('api', {
    runtime: { call: async ({ method }: { method: string }) => read(method) }
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  resetAvatarDesktopStoreForTests()
})

it('leaves the feed unchanged on equal polls, then adopts only changed sections', async () => {
  const items = [inboxItem()]
  const rules = [avatarRule()]
  const entries = [logEntry()]
  serve((method) => {
    switch (method) {
      case 'avatar.state':
        return success(avatarState({ items: structuredClone(items) }))
      case 'avatar.rules':
        return success({ rules: structuredClone(rules), workstreamRules: [] })
      case 'avatar.log':
        return success({ entries: structuredClone(entries) })
      case 'avatar.thread':
        return success({
          sessionId: 'avatar-session',
          tabId: 'avatar-tab',
          worktreeId: 'avatar-home'
        })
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
    expect(changed.rules).toMatchObject({
      kind: 'ready',
      result: { rules: [{ state: 'removed' }] }
    })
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
  serve((method) => {
    if (method === 'avatar.state') {
      return success(avatarState({ session: { sessionId: stateSessionId } }))
    }
    if (method === 'avatar.thread') {
      return success(thread)
    }
    return refused('runtime_unavailable')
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

it('does not retain an earlier owner or failed sections as current data', async () => {
  let stateRuntime = 'runtime-1'
  let detailRuntime = stateRuntime
  let sessionId = 'avatar-session'
  let stateError: string | null = null
  let refuseDetails = false
  serve((method) => {
    switch (method) {
      case 'avatar.state':
        return stateError
          ? refused(stateError)
          : success(avatarState({ session: { sessionId } }), stateRuntime)
      case 'avatar.thread':
        return success({ sessionId, tabId: 'avatar-tab', worktreeId: 'avatar-home' }, detailRuntime)
      case 'avatar.rules':
        return refuseDetails
          ? refused('runtime_unavailable')
          : success(
              { rules: [avatarRule({ text: `Rule on ${detailRuntime}` })], workstreamRules: [] },
              detailRuntime
            )
      case 'avatar.log':
        return refuseDetails
          ? refused('runtime_unavailable')
          : success({ entries: [logEntry({ body: { verb: detailRuntime } })] }, detailRuntime)
      default:
        throw new Error(`Unexpected avatar read: ${method}`)
    }
  })
  const pane = renderHook(() => useAvatarState({ detail: true }))
  try {
    await act(refreshAvatarState)
    expect(pane.result.current.log[0]?.body.verb).toBe('runtime-1')

    stateRuntime = detailRuntime = 'runtime-2'
    await act(refreshAvatarState)
    expect(pane.result.current.log[0]?.body.verb).toBe('runtime-2')

    detailRuntime = 'runtime-3'
    await act(refreshAvatarState)
    expect(pane.result.current).toMatchObject({
      state: null,
      thread: null,
      rules: { kind: 'pending' },
      log: []
    })

    stateRuntime = detailRuntime
    await act(refreshAvatarState)
    expect(pane.result.current.rules).toMatchObject({
      kind: 'ready',
      result: { rules: [{ text: 'Rule on runtime-3' }] }
    })

    refuseDetails = true
    await act(refreshAvatarState)
    expect(pane.result.current).toMatchObject({
      thread: { sessionId },
      rules: { kind: 'failed' },
      log: []
    })
    refuseDetails = false
    await act(refreshAvatarState)
    expect(pane.result.current.log[0]?.body.verb).toBe('runtime-3')

    sessionId = 'replacement-session'
    refuseDetails = true
    await act(refreshAvatarState)
    expect(pane.result.current).toMatchObject({
      thread: { sessionId },
      rules: { kind: 'failed' },
      log: []
    })

    stateError = 'runtime_unavailable'
    await act(refreshAvatarState)
    expect(pane.result.current).toMatchObject({
      available: true,
      state: null,
      thread: null,
      rules: { kind: 'failed' },
      log: []
    })
    stateError = 'forbidden'
    await act(refreshAvatarState)
    expect(pane.result.current.available).toBe(false)
  } finally {
    pane.unmount()
  }
})
