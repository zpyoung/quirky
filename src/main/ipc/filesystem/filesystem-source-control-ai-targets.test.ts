import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../../persistence'
import type { Repo } from '../../../shared/repo-types'

const mocks = vi.hoisted(() => ({ graph: vi.fn() }))
vi.mock('../../repo-worktrees', () => ({ listRepoWorktreeGraph: mocks.graph }))
vi.mock('../registered-worktree-roots-cache', () => ({
  resolveRegisteredWorktreePath: async (path: string) => path
}))
vi.mock('../filesystem-auth', () => ({ resolveAuthorizedPath: vi.fn() }))
import { getRepoForSourceControlAi } from './filesystem-source-control-ai-targets'

const repo: Repo = {
  id: 'repo-1',
  path: resolve('/projects/repo'),
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0
}

function fixture(): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the ownership check reads only these store methods.
  return { getRepo: () => repo, getAllWorktreeMeta: () => ({}) } as unknown as Store
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.graph.mockImplementation(async (_repo: Repo) => [
    { path: resolve('/workspaces/feature-extra') }
  ])
})

describe('source control AI repo ownership for a detected worktree', () => {
  it('does not claim a worktree the repo listing does not name', async () => {
    await expect(
      getRepoForSourceControlAi(fixture(), {
        repoId: repo.id,
        worktreePath: resolve('/workspaces/elsewhere')
      })
    ).resolves.toBeNull()
  })
})
