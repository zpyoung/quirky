import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import { resolveNativeChatHttpLinkSourceOwner } from './native-chat-http-link-source-owner'

const mocks = vi.hoisted(() => ({
  runtimeEnvironmentIdWithLegacyFallbackUnlessTwin: vi.fn(),
  getConnectionIdFromState: vi.fn()
}))

vi.mock('@/lib/worktree-runtime-owner', () => ({
  runtimeEnvironmentIdWithLegacyFallbackUnlessTwin:
    mocks.runtimeEnvironmentIdWithLegacyFallbackUnlessTwin
}))
vi.mock('@/lib/connection-owner-resolution', () => ({
  getConnectionIdFromState: mocks.getConnectionIdFromState
}))

const state = {} as AppState

afterEach(() => {
  vi.clearAllMocks()
})

describe('resolveNativeChatHttpLinkSourceOwner', () => {
  it('prefers the workspace runtime owner', () => {
    mocks.runtimeEnvironmentIdWithLegacyFallbackUnlessTwin.mockReturnValue('env-1')

    expect(resolveNativeChatHttpLinkSourceOwner(state, 'wt-1')).toEqual({
      kind: 'runtime',
      runtimeEnvironmentId: 'env-1'
    })
    expect(mocks.getConnectionIdFromState).not.toHaveBeenCalled()
  })

  it('falls back to the SSH connection that owns the workspace', () => {
    mocks.runtimeEnvironmentIdWithLegacyFallbackUnlessTwin.mockReturnValue(null)
    mocks.getConnectionIdFromState.mockReturnValue('ssh-1')

    expect(resolveNativeChatHttpLinkSourceOwner(state, 'wt-1')).toEqual({
      kind: 'ssh',
      connectionId: 'ssh-1'
    })
  })

  it('reads a null connection as local', () => {
    mocks.runtimeEnvironmentIdWithLegacyFallbackUnlessTwin.mockReturnValue(null)
    mocks.getConnectionIdFromState.mockReturnValue(null)

    expect(resolveNativeChatHttpLinkSourceOwner(state, 'wt-1')).toEqual({ kind: 'local' })
  })

  // An unresolved owner must not be mistaken for local: a remote link would then
  // open against the wrong host.
  it('reports an unresolved owner as unknown', () => {
    mocks.runtimeEnvironmentIdWithLegacyFallbackUnlessTwin.mockReturnValue(null)
    mocks.getConnectionIdFromState.mockReturnValue(undefined)

    expect(resolveNativeChatHttpLinkSourceOwner(state, 'wt-1')).toEqual({ kind: 'unknown' })
  })
})
