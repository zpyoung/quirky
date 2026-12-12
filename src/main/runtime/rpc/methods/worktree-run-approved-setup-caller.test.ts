import '../unused-default-rpc-methods.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import { RpcDispatcher } from '../dispatcher'
import type { RpcRequest } from '../core'
import type { RpcCallerIdentity } from '../rpc-caller-identity'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { WORKTREE_METHODS } from './worktree'

const request: RpcRequest = {
  id: 'req-1',
  authToken: 'tok',
  method: 'worktree.runApprovedSetup',
  params: { worktree: 'id:wt-1', approvedSetupHash: 'a-hash-of-the-checkout' }
}

/** A folder workspace has no setup to run, so an admitted caller gets `not_configured` and the
 *  double never reads hooks or starts a terminal. */
function createRuntimeDouble() {
  const showManagedWorktree = vi.fn(async () => ({
    id: 'wt-1',
    repoId: 'folder-1',
    path: '/workspace/folder'
  }))
  const provisionManagedWorktreeTerminals = vi.fn()
  const runtime = {
    getRuntimeId: () => 'test-runtime',
    showManagedWorktree,
    requireStore: () => ({
      getRepo: () => ({ id: 'folder-1', kind: 'folder' }),
      getSettings: () => ({})
    }),
    provisionManagedWorktreeTerminals
  } as unknown as QuirkyRuntimeService
  return { runtime, showManagedWorktree, provisionManagedWorktreeTerminals }
}

describe('worktree.runApprovedSetup callers', () => {
  it("answers the host's own desktop app", async () => {
    const { runtime, showManagedWorktree } = createRuntimeDouble()
    const dispatcher = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })

    await expect(
      dispatcher.dispatch(request, { caller: { kind: 'desktop' } })
    ).resolves.toMatchObject({ ok: true, result: { status: 'not_configured' } })
    expect(showManagedWorktree).toHaveBeenCalledOnce()
  })

  it.each<[string, { caller?: RpcCallerIdentity; clientKind?: 'mobile' | 'runtime' }]>([
    [
      'a paired desktop, web client or CLI',
      { caller: { kind: 'paired-device', deviceId: 'paired-runtime' }, clientKind: 'runtime' }
    ],
    [
      'a paired phone',
      { caller: { kind: 'paired-device', deviceId: 'paired-phone' }, clientKind: 'mobile' }
    ],
    ['an agent CLI', { caller: { kind: 'local-cli' } }],
    ['an in-process agent', { caller: { kind: 'avatar', sessionId: 'avatar-session' } }],
    ['a caller with no identity', {}]
  ])('sends %s to the host before it reads or starts anything', async (_label, transport) => {
    const { runtime, showManagedWorktree, provisionManagedWorktreeTerminals } =
      createRuntimeDouble()
    const dispatcher = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })

    await expect(dispatcher.dispatch(request, transport)).resolves.toMatchObject({
      ok: true,
      result: { status: 'host_only' }
    })
    expect(showManagedWorktree).not.toHaveBeenCalled()
    expect(provisionManagedWorktreeTerminals).not.toHaveBeenCalled()
  })
})
