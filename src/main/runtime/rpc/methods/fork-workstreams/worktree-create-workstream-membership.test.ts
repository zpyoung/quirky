import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getWorkstreamWorkerHooks,
  setWorkstreamWorkerHooks,
  type WorkstreamWorkerHooks
} from '../../../orchestration/workstream-worker-hooks'
import { registerOrchestratorCreatedWorktree } from './worktree-create-workstream-membership'

describe('registerOrchestratorCreatedWorktree', () => {
  const previousHooks = getWorkstreamWorkerHooks()
  let registerOwnedMember: ReturnType<typeof vi.fn<WorkstreamWorkerHooks['registerOwnedMember']>>

  beforeEach(() => {
    registerOwnedMember = vi.fn<WorkstreamWorkerHooks['registerOwnedMember']>(() =>
      Promise.resolve()
    )
    setWorkstreamWorkerHooks({
      ...previousHooks,
      workstreamForOrchestratorSession: (sessionId) =>
        sessionId === 'claude_orch'
          ? { workstreamId: 'ws_1', role: 'orchestrator' }
          : sessionId === 'claude_liaison'
            ? { workstreamId: 'ws_1', role: 'liaison' }
            : null,
      registerOwnedMember
    })
  })

  afterEach(() => {
    setWorkstreamWorkerHooks(previousHooks)
  })

  function register(sessionId: string | undefined) {
    return registerOrchestratorCreatedWorktree({
      context: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the caller resolver reads only sessionId.
        orchestrationCaller: sessionId ? ({ sessionId } as never) : undefined,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a verified caller never reaches the runtime.
        runtime: {} as never
      },
      params: {},
      repo: { connectionId: null },
      worktree: { id: 'repo::created', branch: 'refs/heads/you/acme-412' }
    })
  }

  it('makes an orchestrator’s worktree an owned member on its bare branch', async () => {
    await expect(register('claude_orch')).resolves.toEqual({
      workstreamId: 'ws_1',
      registered: true
    })
    expect(registerOwnedMember).toHaveBeenCalledWith('ws_1', {
      hostId: 'local',
      workspaceKey: 'worktree:repo::created',
      branch: 'you/acme-412'
    })
  })

  it.each([
    ['the user', undefined],
    ['a liaison', 'claude_liaison'],
    ['an agent outside any workstream', 'claude_other']
  ])('leaves a worktree %s creates alone', async (_who, sessionId) => {
    await expect(register(sessionId)).resolves.toBeUndefined()
    expect(registerOwnedMember).not.toHaveBeenCalled()
  })
})
