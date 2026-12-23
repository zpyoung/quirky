import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type * as RuntimeRpcClient from '@/runtime/runtime-rpc-client'
import {
  lookupGitHubWorkItemDetailsForSource,
  lookupGitHubWorkItemByOwnerRepoForSource
} from './github-work-item-source-lookup'
import type { TaskSourceContext } from '../../../shared/task-source-context'

vi.mock('@/runtime/runtime-rpc-client', async () => {
  const actual = await vi.importActual<typeof RuntimeRpcClient>('@/runtime/runtime-rpc-client')
  return {
    ...actual,
    callRuntimeRpc: vi.fn()
  }
})

const runtimeSourceContext: TaskSourceContext = {
  kind: 'task-source',
  provider: 'github',
  projectId: 'project-1',
  hostId: 'runtime:env-1',
  repoId: 'runtime-repo'
}

describe('GitHub source lookup routing', () => {
  beforeEach(() => {
    vi.mocked(callRuntimeRpc).mockReset()
  })

  it.each(['local', 'ssh:build-box'] as const)(
    'forwards %s source identity to this machine with the exact repository',
    async (hostId) => {
      const sourceContext: TaskSourceContext = { ...runtimeSourceContext, hostId, repoId: 'repo' }
      await lookupGitHubWorkItemByOwnerRepoForSource({
        repoPath: '/repo',
        repoId: 'repo',
        sourceContext,
        owner: 'acme',
        repo: 'quirky',
        host: 'github.com',
        number: 42,
        type: 'pr'
      })
      expect(callRuntimeRpc).toHaveBeenCalledExactlyOnceWith(
        { kind: 'local' },
        'github.workItemByOwnerRepo',
        {
          repo: 'path:/repo',
          repoHostId: hostId,
          owner: 'acme',
          ownerRepo: 'quirky',
          host: 'github.com',
          number: 42,
          type: 'pr'
        },
        { timeoutMs: 30_000 }
      )
    }
  )

  it('routes exact repository lookup to its source runtime instead of this machine', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValue(null)
    await lookupGitHubWorkItemByOwnerRepoForSource({
      repoPath: '/repo',
      repoId: 'renderer-repo',
      sourceContext: runtimeSourceContext,
      owner: 'acme',
      repo: 'quirky',
      host: 'github.com',
      number: 42,
      type: 'pr'
    })
    expect(callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'env-1' },
      'github.workItemByOwnerRepo',
      {
        repo: 'runtime-repo',
        owner: 'acme',
        ownerRepo: 'quirky',
        host: 'github.com',
        number: 42,
        type: 'pr'
      },
      { timeoutMs: 30_000 }
    )
  })

  it('routes runtime-owned GitHub details through runtime RPC', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValue(null)

    await expect(
      lookupGitHubWorkItemDetailsForSource({
        repoPath: '/home/runtime/app',
        repoId: 'renderer-repo',
        sourceContext: runtimeSourceContext,
        number: 42,
        type: 'issue',
        ownerRepo: { owner: 'fork-owner', repo: 'widgets', host: 'github.com' }
      })
    ).resolves.toBeNull()

    expect(callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'env-1' },
      'github.workItemDetails',
      {
        repo: 'runtime-repo',
        number: 42,
        type: 'issue',
        ownerRepo: { owner: 'fork-owner', repo: 'widgets', host: 'github.com' }
      },
      { timeoutMs: 30_000 }
    )
  })

  it('uses the row’s runtime owner when no task source is attached', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValue(null)
    await lookupGitHubWorkItemDetailsForSource({
      repoPath: '/shared/widgets',
      repoId: 'shared-id',
      repoOwnerExecutionHostId: 'runtime:env-2',
      number: 42,
      type: 'pr'
    })
    expect(callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'env-2' },
      'github.workItemDetails',
      { repo: 'shared-id', number: 42, type: 'pr' },
      { timeoutMs: 30_000 }
    )
  })

  it('refuses conflicting row and task owners before requesting private details', async () => {
    await expect(
      lookupGitHubWorkItemDetailsForSource({
        repoPath: '/shared/widgets',
        repoId: 'shared-id',
        repoOwnerExecutionHostId: 'runtime:env-2',
        sourceContext: runtimeSourceContext,
        number: 42,
        type: 'pr'
      })
    ).rejects.toThrow('different machines')
    expect(callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('uses the renderer repo id for runtime details when the source has no repo id', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValue(null)

    await lookupGitHubWorkItemDetailsForSource({
      repoPath: '/home/runtime/app',
      repoId: 'renderer-repo',
      sourceContext: { ...runtimeSourceContext, repoId: null },
      number: 42,
      type: 'pr'
    })

    expect(callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'env-1' },
      'github.workItemDetails',
      { repo: 'renderer-repo', number: 42, type: 'pr' },
      { timeoutMs: 30_000 }
    )
  })

  it('sends local GitHub details to this machine under the source host', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValue(null)

    await expect(
      lookupGitHubWorkItemDetailsForSource({
        repoPath: '/workspace/app',
        repoId: 'local-repo',
        sourceContext: { ...runtimeSourceContext, hostId: 'local', repoId: 'local-repo' },
        number: 42,
        type: 'issue'
      })
    ).resolves.toBeNull()

    expect(callRuntimeRpc).toHaveBeenCalledExactlyOnceWith(
      { kind: 'local' },
      'github.workItemDetails',
      { repo: 'path:/workspace/app', repoHostId: 'local', number: 42, type: 'issue' },
      { timeoutMs: 30_000 }
    )
  })

  it('sends a local issue row repository to the repo-scoped details method', async () => {
    const ownerRepo = { owner: 'fork-owner', repo: 'widgets', host: 'github.com' }
    vi.mocked(callRuntimeRpc).mockResolvedValue(null)

    await lookupGitHubWorkItemDetailsForSource({
      repoPath: '/home/fixture/widgets',
      repoId: 'local-repo',
      number: 12,
      type: 'issue',
      ownerRepo
    })

    expect(callRuntimeRpc).toHaveBeenCalledExactlyOnceWith(
      { kind: 'local' },
      'github.workItemDetails',
      { repo: 'path:/home/fixture/widgets', number: 12, type: 'issue', ownerRepo },
      { timeoutMs: 30_000 }
    )
  })
})
