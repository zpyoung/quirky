import { describe, expect, it, vi } from 'vitest'
import { WORKTREE_TAGS_RUNTIME_CAPABILITY } from '../../../src/shared/worktree-runtime-capabilities'
import { mountHook } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { ConnectionState, RpcResponse } from '../transport/types'
import { INITIAL_MOBILE_VIEW, type MobileViewState } from '../worktree/workspace-view-settings'
import { useHostViewSaving } from './use-host-view-saving'

const create = { kind: 'new', id: 'view-1', name: 'Mine', starred: true, createdAt: 5 } as const

function saving(
  replies: RpcResponse[],
  options: { connState?: ConnectionState; hostCapabilities?: string[] } = {}
) {
  const client = rpcTestClient(replies)
  const applySavedView = vi.fn<(next: MobileViewState) => void>()
  const hook = mountHook(useHostViewSaving, {
    client,
    connState: options.connState ?? 'connected',
    hostCapabilities: options.hostCapabilities ?? [WORKTREE_TAGS_RUNTIME_CAPABILITY],
    viewRef: { current: INITIAL_MOBILE_VIEW },
    clientRef: { current: client },
    applySavedView
  })
  return { hook, applySavedView, sent: () => client.sendRequest.mock.calls }
}

describe('saving a view to the desktop', () => {
  it('adds to the list the desktop holds now, and then shows the view on this phone only', async () => {
    const other = { id: 'other', name: 'Made on desktop meanwhile' }
    const { hook, applySavedView, sent } = saving([
      rpcOk({ ui: { savedWorkspaceViews: [other] } }),
      rpcOk({})
    ])
    expect(await hook.current.saveView(create)).toBeNull()
    expect(sent().map(([method]) => method)).toEqual(['ui.get', 'ui.set'])
    expect(sent()[1]?.[1]).toEqual({
      savedWorkspaceViews: [other, expect.objectContaining({ id: 'view-1', name: 'Mine' })]
    })
    expect(applySavedView.mock.calls[0]?.[0].activeViewId).toBe('view-1')
  })

  it.each<[string, RpcResponse[], ConnectionState]>([
    ['the phone is offline', [], 'reconnecting'],
    ['the desktop refuses the write', [rpcOk({ ui: {} }), rpcFail('no')], 'connected'],
    ['the reply is lost', [rpcOk({ ui: {} })], 'connected']
  ])('reports the failure and changes nothing here when %s', async (_name, replies, connState) => {
    const { hook, applySavedView } = saving(replies, { connState })
    expect(await hook.current.saveView(create)).toEqual(expect.any(String))
    expect(applySavedView).not.toHaveBeenCalled()
  })

  it('offers no saving to a desktop that predates saved views', () => {
    expect(saving([], { hostCapabilities: [] }).hook.current.canSaveViews).toBe(false)
  })
})
