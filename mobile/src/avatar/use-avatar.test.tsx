import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import { useAvatar, type AvatarView } from './use-avatar'

vi.mock('./avatar-host-store', () => ({ recordAvatarCapability: vi.fn() }))

it('clears cached chat authority when the host omits the exact session or reports another one', async () => {
  const id = 'avatar-session'
  const thread = { sessionId: id, tabId: 'avatar-tab', worktreeId: 'folder:home' }
  let session: { sessionId?: string | null } = { sessionId: id }
  const sendRequest = async (method: string): Promise<RpcResponse> => {
    if (method === 'avatar.state') {
      return {
        id: method,
        ok: true,
        result: {
          session: {
            status: 'running',
            downReason: null,
            providerSessionId: null,
            tabId: thread.tabId,
            homeWorkspaceKey: thread.worktreeId,
            engine: 'claude',
            fallbackUntil: null,
            restarts: [],
            turnOriginsByTurnId: {},
            updatedAt: 1,
            ...session
          },
          needsYou: 0,
          items: []
        }
      }
    }
    if (method === 'avatar.thread') {
      return { id: method, ok: true, result: thread }
    }
    throw new Error(`Unexpected method: ${method}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: avatar polling uses only the request port.
  const client = { sendRequest } as RpcClient
  const observed: { view?: AvatarView } = {}
  function PollingScreen() {
    observed.view = useAvatar({ hostId: 'fixture-owner', client, connState: 'connected' })
    return null
  }
  let rendered: ReactTestRenderer | null = null
  try {
    await act(async () => {
      rendered = create(createElement(PollingScreen))
    })
    expect(observed.view?.thread).toEqual(thread)
    session = {}
    await act(async () => observed.view?.refresh())
    expect(observed.view?.state?.session.sessionId).toBeNull()
    expect(observed.view?.thread).toBeNull()
    session = { sessionId: 'replacement-session' }
    await act(async () => observed.view?.refresh())
    expect(observed.view?.thread).toBeNull()
    session = { sessionId: id }
    await act(async () => observed.view?.refresh())
    expect(observed.view?.thread).toEqual(thread)
  } finally {
    act(() => rendered?.unmount())
  }
})
