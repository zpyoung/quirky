import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('./runtime-rpc-client', () => ({ callRuntimeRpc: rpc.call }))

import { gitHubSlugApiForWorkspace } from './github-slug-owner-api'

const comment = { owner: 'acme', repo: 'widgets', host: 'github.com', commentId: 5 }

beforeEach(() => {
  rpc.call.mockReset().mockResolvedValue({ ok: true })
})

describe('gitHubSlugApiForWorkspace', () => {
  it.each([
    {
      owner: { connectionId: 'builder' },
      target: { kind: 'local' },
      accountRepo: { repo: 'path:/work/widgets', repoHostId: 'ssh:builder' }
    },
    {
      owner: { executionHostId: 'runtime:server' as const },
      target: { kind: 'environment', environmentId: 'server' },
      accountRepo: { repo: 'repo-1' }
    }
  ])(
    'names the repo whose account edits and deletes comments: $accountRepo',
    async ({ owner, target, accountRepo }) => {
      const api = gitHubSlugApiForWorkspace({ id: 'repo-1', path: '/work/widgets', ...owner }, null)

      await api.updateIssueCommentBySlug({ ...comment, body: 'edited' })
      await api.deleteIssueCommentBySlug(comment)

      expect(rpc.call).toHaveBeenNthCalledWith(
        1,
        target,
        'github.project.updateIssueCommentBySlug',
        { ...comment, body: 'edited', accountRepo },
        expect.anything()
      )
      expect(rpc.call).toHaveBeenNthCalledWith(
        2,
        target,
        'github.project.deleteIssueCommentBySlug',
        { ...comment, accountRepo },
        expect.anything()
      )
    }
  )
})
