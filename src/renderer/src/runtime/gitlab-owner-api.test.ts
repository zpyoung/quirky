import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.hoisted(() => ({ call: vi.fn(), supports: vi.fn() }))

vi.mock('./runtime-rpc-client', () => ({
  callRuntimeRpc: rpc.call,
  runtimeEnvironmentSupportsCapability: rpc.supports
}))

import { gitLabApiFor } from './gitlab-owner-api'
import { forgeCredentialTarget, forgeOwnerHostIdForWorkspace } from './forge-credential-target'

beforeEach(() => {
  rpc.call.mockReset().mockResolvedValue({ items: [] })
  rpc.supports.mockReset().mockResolvedValue(true)
})

describe('gitLabApiFor', () => {
  it('reads a server-owned repo on that server', async () => {
    const selector = {
      repoPath: '/work/app',
      repoId: 'server-repo',
      repoOwnerExecutionHostId: 'runtime:owner-server'
    }
    await gitLabApiFor(selector).listIssues({ ...selector, state: 'opened' })

    expect(rpc.call).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'owner-server' },
      'gitlab.listIssues',
      expect.objectContaining({ repo: 'id:server-repo', state: 'opened' }),
      { timeoutMs: 30_000 }
    )
  })

  it("loads a server-owned repo's reviewers from that server", async () => {
    const reviewer = {
      id: 7,
      username: 'ana',
      name: 'Ana',
      avatarUrl: 'https://gitlab.example.com/ana.png'
    }
    rpc.call.mockResolvedValue([reviewer])
    const selector = {
      repoPath: '/work/app',
      repoId: 'server-repo',
      repoOwnerExecutionHostId: 'runtime:owner-server'
    }

    await expect(gitLabApiFor(selector).listAssignableUsers(selector)).resolves.toEqual([reviewer])
    expect(rpc.call).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'owner-server' },
      'gitlab.listAssignableUsers',
      expect.objectContaining({ repo: 'id:server-repo' }),
      { timeoutMs: 30_000 }
    )
  })

  it('offers no reviewers from a server older than the reviewer RPC', async () => {
    rpc.call.mockRejectedValue(
      Object.assign(new Error('Unknown method'), { code: 'method_not_found' })
    )
    const selector = {
      repoPath: '/work/app',
      repoId: 'server-repo',
      repoOwnerExecutionHostId: 'runtime:owner-server'
    }

    await expect(gitLabApiFor(selector).listAssignableUsers(selector)).resolves.toEqual([])
  })

  it('surfaces other reviewer lookup failures', async () => {
    rpc.call.mockRejectedValue(Object.assign(new Error('glab failed'), { code: 'runtime_error' }))
    const selector = {
      repoPath: '/work/app',
      repoId: 'server-repo',
      repoOwnerExecutionHostId: 'runtime:owner-server'
    }

    await expect(gitLabApiFor(selector).listAssignableUsers(selector)).rejects.toThrow(
      'glab failed'
    )
  })

  it.each(['ssh:devbox', 'local'])(
    'names a %s repo to this computer by id and owning host',
    async (repoOwnerExecutionHostId) => {
      const selector = { repoPath: '/work/app', repoId: 'repo', repoOwnerExecutionHostId }
      await gitLabApiFor(selector).listIssues(selector)

      expect(rpc.call).toHaveBeenCalledExactlyOnceWith({ kind: 'local' }, 'gitlab.listIssues', {
        repo: 'id:repo',
        repoHostId: repoOwnerExecutionHostId
      })
    }
  )

  it('does not send the owner guard to a paired server', async () => {
    rpc.call.mockResolvedValue(null)
    const selector = {
      repoPath: '/work/app',
      repoId: 'server-repo',
      repoOwnerExecutionHostId: 'runtime:owner-server'
    }
    await gitLabApiFor(selector).workItemDetails({ ...selector, iid: 42, type: 'mr' })

    expect(rpc.call).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'owner-server' },
      'gitlab.workItemDetails',
      { repo: 'id:server-repo', repoId: 'server-repo', repoPath: '/work/app', iid: 42, type: 'mr' },
      { timeoutMs: 30_000 }
    )
  })

  it('lets a task source name the host and the server-side repo id', async () => {
    const selector = {
      repoPath: '/work/app',
      repoId: 'renderer-id',
      repoOwnerExecutionHostId: 'runtime:owner-server',
      sourceContext: {
        kind: 'task-source' as const,
        provider: 'gitlab' as const,
        projectId: 'p',
        hostId: 'runtime:owner-server' as const,
        repoId: 'server-side-id'
      }
    }
    await gitLabApiFor(selector).listIssues(selector)

    expect(rpc.call).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'owner-server' },
      'gitlab.listIssues',
      expect.objectContaining({ repo: 'id:server-side-id' }),
      expect.anything()
    )
  })

  it('refuses conflicting task and registered repository owners without calling either host', async () => {
    const selector = {
      repoPath: '/work/app',
      repoId: 'repo',
      repoOwnerExecutionHostId: 'local',
      sourceContext: {
        kind: 'task-source',
        provider: 'gitlab',
        projectId: 'p',
        hostId: 'runtime:owner-server',
        repoId: 'repo'
      }
    } satisfies Parameters<typeof gitLabApiFor>[0]
    await expect(gitLabApiFor(selector).listIssues(selector)).rejects.toThrow('different machines')
    expect(rpc.call).not.toHaveBeenCalled()
  })

  it('rejects instead of guessing when the owner is unresolved', async () => {
    const selector = {
      repoPath: '/work/app',
      repoOwnerExecutionHostId: 'runtime:unresolved-owner'
    }

    expect(() => forgeCredentialTarget(selector)).toThrow()
    await expect(gitLabApiFor(selector).listIssues(selector)).rejects.toThrow(
      'The machine that owns this repository is not known yet'
    )
    expect(rpc.call).not.toHaveBeenCalled()
  })

  it('rejects a repository row from a different owner than the workspace', () => {
    expect(() =>
      forgeOwnerHostIdForWorkspace(
        { executionHostId: 'runtime:other-server' },
        { hostId: 'ssh:devbox', runtimeOwnerEnvironmentId: 'owner-server' }
      )
    ).toThrow('different machines')
  })

  it('sends an SSH workspace behind a server to that server, a direct SSH one to this computer', async () => {
    const repo = { executionHostId: 'runtime:owner-server' as const }
    const nested = forgeOwnerHostIdForWorkspace(repo, {
      hostId: 'ssh:devbox',
      runtimeOwnerEnvironmentId: 'owner-server'
    })
    const selector = { repoPath: '/work/app', repoId: 'repo', repoOwnerExecutionHostId: nested }
    await gitLabApiFor(selector).listIssues(selector)

    expect(rpc.call).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'owner-server' },
      'gitlab.listIssues',
      expect.anything(),
      expect.anything()
    )
    expect(forgeOwnerHostIdForWorkspace({ connectionId: 'devbox' }, { hostId: 'ssh:devbox' })).toBe(
      'ssh:devbox'
    )
    expect(forgeOwnerHostIdForWorkspace({ connectionId: 'devbox' }, null)).toBe('ssh:devbox')
  })
})
