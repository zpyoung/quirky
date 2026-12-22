import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runtimeTargetForWorkspaceOwner } from '@/lib/resolve-owner'
import { clearRuntimeCompatibilityCacheForTests } from '@/runtime/runtime-rpc-client'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/runtime-compatibility-test-fixture'
import { getRuntimeGitDiff } from '@/runtime/runtime-git-diff-client'
import { localRuntimeApi } from '@/runtime/local-runtime-call.test-fixture'
import type { HandoffTargetResolution } from './handoff-target-resolution'
import { fetchHandoffRepoState } from './handoff-repo-state'

vi.mock('@/lib/resolve-owner', () => ({
  runtimeTargetForWorkspaceOwner: vi.fn()
}))

const gitStatus = vi.fn()
const gitDiff = vi.fn()
let runtime: ReturnType<typeof localRuntimeApi>
const runtimeEnvironmentCall = vi.fn()
const runtimeEnvironmentSubscribe = vi.fn()
const runtimeEnvironmentCancelSubscription = vi.fn()

const status = {
  branch: 'feature/handoff',
  conflictOperation: 'unknown' as const,
  entries: [{ path: 'src/changed.ts', status: 'modified' as const, area: 'unstaged' as const }]
}

function target(overrides: Partial<HandoffTargetResolution> = {}): HandoffTargetResolution {
  return {
    worktreeId: 'repo::/worktree',
    workspacePath: '/worktree',
    initialCwd: '/worktree',
    sshConnectionId: null,
    runtimeEnvironmentId: null,
    isFolderWorkspace: false,
    ...overrides
  }
}

beforeEach(() => {
  clearRuntimeCompatibilityCacheForTests()
  vi.mocked(runtimeTargetForWorkspaceOwner).mockReset()
  gitStatus.mockReset()
  gitDiff.mockReset()
  runtime = localRuntimeApi({ 'git.status': gitStatus, 'git.diff': gitDiff })
  runtimeEnvironmentCall.mockReset()
  runtimeEnvironmentSubscribe.mockReset()
  runtimeEnvironmentCancelSubscription.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('window', {
    api: {
      runtime,
      runtimeEnvironments: {
        call: runtimeEnvironmentCall,
        subscribe: runtimeEnvironmentSubscribe,
        cancelSubscription: runtimeEnvironmentCancelSubscription
      }
    }
  })
})

describe('handoff repo-state diff cancellation', () => {
  it('does not start local diff work for a pre-aborted request', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(
      getRuntimeGitDiff(
        {
          target: { kind: 'local' },
          worktreeId: 'repo::/worktree',
          worktreePath: '/worktree',
          connectionId: 'ssh-dev'
        },
        { filePath: 'src/changed.ts', staged: false, signal: controller.signal }
      )
    ).rejects.toMatchObject({ name: 'AbortError' })

    expect(runtime.call).not.toHaveBeenCalled()
    expect(runtime.cancelCall).not.toHaveBeenCalled()
  })

  it('removes cancellation after a signalled local diff settles', async () => {
    gitDiff.mockResolvedValue({
      kind: 'text',
      originalContent: 'before',
      modifiedContent: 'after',
      originalIsBinary: false,
      modifiedIsBinary: false
    })
    const controller = new AbortController()

    await getRuntimeGitDiff(
      {
        target: { kind: 'local' },
        worktreeId: 'repo::/worktree',
        worktreePath: '/worktree',
        connectionId: 'ssh-dev'
      },
      { filePath: 'src/changed.ts', staged: false, signal: controller.signal }
    )
    controller.abort()

    expect(runtime.cancelCall).not.toHaveBeenCalled()
  })

  it('aborts a pending local-runtime diff of an SSH workspace and rejects the handoff promptly', async () => {
    vi.mocked(runtimeTargetForWorkspaceOwner).mockReturnValue({ kind: 'local' })
    gitStatus.mockResolvedValue(status)
    const diff = Promise.withResolvers<never>()
    gitDiff.mockReturnValue(diff.promise)
    const controller = new AbortController()

    const pending = fetchHandoffRepoState({
      state: { settings: null },
      target: target({ sshConnectionId: 'ssh-dev' }),
      includeDiffBodies: true,
      signal: controller.signal
    })
    await vi.waitFor(() => expect(gitDiff).toHaveBeenCalledOnce())
    const callId = runtime.call.mock.calls.find(([request]) => request.method === 'git.diff')?.[0]
      .callId

    const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    await assertion

    expect(runtime.cancelCall).toHaveBeenCalledWith(callId)
    expect(callId).toEqual(expect.any(String))
  })

  it('aborts a pending remote-runtime diff without serializing the signal', async () => {
    vi.mocked(runtimeTargetForWorkspaceOwner).mockReturnValue({
      kind: 'environment',
      environmentId: 'env-1'
    })
    const diffUnsubscribe = vi.fn()
    const stalledCall = Promise.withResolvers<never>()
    runtimeEnvironmentCall.mockImplementation((request) => {
      if (request.method === 'status.get') {
        return Promise.resolve(createCompatibleRuntimeStatusResponse())
      }
      return stalledCall.promise
    })
    runtimeEnvironmentSubscribe.mockImplementation((request, callbacks) => {
      if (request.method === 'git.status') {
        callbacks.onResponse({
          id: 'status',
          ok: true,
          result: status,
          _meta: { runtimeId: 'remote-runtime' }
        })
        return Promise.resolve({ unsubscribe: vi.fn() })
      }
      return Promise.resolve({ unsubscribe: diffUnsubscribe })
    })
    const controller = new AbortController()

    const pending = fetchHandoffRepoState({
      state: { settings: null },
      target: target({ runtimeEnvironmentId: 'env-1' }),
      includeDiffBodies: true,
      signal: controller.signal
    })
    await vi.waitFor(() =>
      expect(runtimeEnvironmentSubscribe).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'git.diff' }),
        expect.anything()
      )
    )

    const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    await assertion

    expect(diffUnsubscribe).toHaveBeenCalledOnce()
    const diffRequest = runtimeEnvironmentSubscribe.mock.calls.find(
      ([request]) => request.method === 'git.diff'
    )?.[0]
    expect(diffRequest?.params).toEqual({
      worktree: 'id:repo::/worktree',
      filePath: 'src/changed.ts',
      staged: false
    })
  })
})
