import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type * as RuntimeRpcClient from '@/runtime/runtime-rpc-client'
import {
  listGitLabWorkItemsForSource,
  lookupGitLabWorkItemByPathForSource
} from './gitlab-work-item-source-lookup'
import type { GitLabPagedResult, GitLabWorkItem } from '../../../shared/gitlab-types'
import type { TaskSourceContext } from '../../../shared/task-source-context'

vi.mock('@/runtime/runtime-rpc-client', async () => {
  const actual = await vi.importActual<typeof RuntimeRpcClient>('@/runtime/runtime-rpc-client')
  return {
    ...actual,
    callRuntimeRpc: vi.fn()
  }
})

function gitlabItem(overrides: Partial<GitLabWorkItem> = {}): GitLabWorkItem {
  return {
    id: 'gitlab-mr-7',
    type: 'mr',
    number: 7,
    title: 'Runtime MR',
    state: 'opened',
    url: 'https://gitlab.com/acme/app/-/merge_requests/7',
    labels: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    author: null,
    repoId: 'runtime-repo',
    ...overrides
  }
}

const runtimeSourceContext: TaskSourceContext = {
  kind: 'task-source',
  provider: 'gitlab',
  projectId: 'project-1',
  hostId: 'runtime:env-1',
  repoId: 'runtime-repo'
}

describe('GitLab source lookup routing', () => {
  beforeEach(() => {
    vi.mocked(callRuntimeRpc).mockReset()
  })

  it('routes runtime-owned GitLab URL lookup through runtime RPC', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValue(gitlabItem({ repoId: 'runtime-returned' }))

    await expect(
      lookupGitLabWorkItemByPathForSource({
        repoPath: '/workspace/app',
        repoId: 'renderer-repo',
        sourceContext: runtimeSourceContext,
        host: 'gitlab.com',
        path: 'acme/app',
        iid: 7,
        type: 'mr'
      })
    ).resolves.toMatchObject({ repoId: 'renderer-repo', number: 7 })

    expect(callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'env-1' },
      'gitlab.workItemByPath',
      expect.objectContaining({
        repo: 'id:runtime-repo',
        host: 'gitlab.com',
        path: 'acme/app',
        iid: 7,
        type: 'mr'
      }),
      { timeoutMs: 30_000 }
    )
  })

  it('routes runtime-owned GitLab work item lists through runtime RPC', async () => {
    const result: GitLabPagedResult<GitLabWorkItem> = {
      items: [gitlabItem({ repoId: 'runtime-returned' })],
      page: 1,
      perPage: 12,
      totalCount: 1,
      totalPages: 1
    }
    vi.mocked(callRuntimeRpc).mockResolvedValue(result)

    await expect(
      listGitLabWorkItemsForSource({
        repoPath: '/workspace/app',
        repoId: 'renderer-repo',
        sourceContext: runtimeSourceContext,
        state: 'opened',
        page: 1,
        perPage: 12,
        query: 'fix login'
      })
    ).resolves.toMatchObject({ items: [{ repoId: 'renderer-repo', number: 7 }] })

    // Why (#6263): the typed query must reach the runtime RPC so GitLab search
    // actually filters; previously the field was never threaded through.
    expect(callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'env-1' },
      'gitlab.listWorkItems',
      expect.objectContaining({
        repo: 'id:runtime-repo',
        state: 'opened',
        page: 1,
        perPage: 12,
        query: 'fix login'
      }),
      { timeoutMs: 30_000 }
    )
  })

  it('forwards the search query to local GitLab work item lists on this machine', async () => {
    const localSourceContext: TaskSourceContext = {
      ...runtimeSourceContext,
      hostId: 'local',
      repoId: 'local-repo'
    }
    vi.mocked(callRuntimeRpc).mockResolvedValue({
      items: [gitlabItem({ repoId: 'local-returned' })],
      page: 1,
      perPage: 12,
      totalCount: 1,
      totalPages: 1
    })

    await expect(
      listGitLabWorkItemsForSource({
        repoPath: '/workspace/app',
        repoId: 'local-repo',
        sourceContext: localSourceContext,
        state: 'opened',
        page: 1,
        perPage: 12,
        query: 'fix login'
      })
    ).resolves.toMatchObject({ items: [{ repoId: 'local-repo', number: 7 }] })

    expect(callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'gitlab.listWorkItems', {
      repo: 'id:local-repo',
      repoHostId: 'local',
      state: 'opened',
      page: 1,
      perPage: 12,
      query: 'fix login'
    })
  })

  it('keeps local GitLab lookups on this machine with the source host', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValue(gitlabItem({ repoId: 'local-returned' }))

    await expect(
      lookupGitLabWorkItemByPathForSource({
        repoPath: '/workspace/app',
        repoId: 'local-repo',
        sourceContext: { ...runtimeSourceContext, hostId: 'local', repoId: 'local-repo' },
        host: 'gitlab.com',
        path: 'acme/app',
        iid: 7,
        type: 'mr'
      })
    ).resolves.toMatchObject({ repoId: 'local-repo', number: 7 })

    expect(callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'gitlab.workItemByPath', {
      repo: 'id:local-repo',
      repoHostId: 'local',
      host: 'gitlab.com',
      path: 'acme/app',
      iid: 7,
      type: 'mr'
    })
  })
})
