import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getOwner, captureGuard, listFiles, searchPaths } = vi.hoisted(() => ({
  getOwner: vi.fn(),
  captureGuard: vi.fn(),
  listFiles: vi.fn(),
  searchPaths: vi.fn()
}))
vi.mock('@/components/right-sidebar/file-explorer-operation-owner', () => ({
  getFileExplorerOperationOwner: getOwner,
  captureFileExplorerOperationGuard: captureGuard
}))
vi.mock('@/runtime/runtime-file-search-client', () => ({
  listRuntimeFiles: listFiles,
  searchRuntimeFilePaths: searchPaths
}))

import { findUniqueWorkspaceFileByName } from './chat-workspace-filename-lookup'

const scope = { worktreeId: 'wt', worktreePath: '/ws', runtimeEnvironmentId: null }
const assertCurrent = vi.fn()

function useLocalOwner(): void {
  getOwner.mockReturnValue({ kind: 'local' })
  captureGuard.mockReturnValue({
    route: { target: { kind: 'local' }, expectedExecutionHostId: 'local' },
    assertCurrent
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  useLocalOwner()
})

describe('findUniqueWorkspaceFileByName', () => {
  it('returns the one exact match, listing only the admitted workspace', async () => {
    listFiles.mockResolvedValue(['docs/specs/logic.md', 'docs/specs/logic.md.bak', 'src/logic.mdx'])
    await expect(findUniqueWorkspaceFileByName(scope, 'logic.md')).resolves.toBe(
      'docs/specs/logic.md'
    )
    expect(listFiles).toHaveBeenCalledWith(
      expect.objectContaining({ target: { kind: 'local' }, worktreePath: '/ws' }),
      expect.objectContaining({
        rootPath: '/ws',
        nameFilter: 'logic.md',
        includeIgnored: false,
        followSymlinks: false
      })
    )
    expect(assertCurrent).toHaveBeenCalled()
  })

  it('leaves an ambiguous name as text', async () => {
    listFiles.mockResolvedValue(['a/logic.md', 'b/logic.md'])
    await expect(findUniqueWorkspaceFileByName(scope, 'logic.md')).resolves.toBeNull()
  })

  it('leaves a missing name as text', async () => {
    listFiles.mockResolvedValue(['a/other.md'])
    await expect(findUniqueWorkspaceFileByName(scope, 'logic.md')).resolves.toBeNull()
  })

  it('does not trust one match on a page that may be cut short', async () => {
    listFiles.mockResolvedValue(
      Array.from({ length: 64 }, (_, index) => (index === 0 ? 'a/logic.md' : `x/logic.md${index}`))
    )
    await expect(findUniqueWorkspaceFileByName(scope, 'logic.md')).resolves.toBeNull()
  })

  it.each(['../logic.md', '/etc/logic.md', 'a/../logic.md', 'a\\logic.md'])(
    'refuses a listing entry outside the workspace root: %s',
    async (entry) => {
      listFiles.mockResolvedValue([entry])
      await expect(findUniqueWorkspaceFileByName(scope, 'logic.md')).resolves.toBeNull()
    }
  )

  it('asks nothing when the owner is unresolved', async () => {
    getOwner.mockReturnValue({ kind: 'unresolved' })
    await expect(findUniqueWorkspaceFileByName(scope, 'logic.md')).resolves.toBeNull()
    expect(listFiles).not.toHaveBeenCalled()
    expect(searchPaths).not.toHaveBeenCalled()
  })

  it('asks nothing when the chat tab runs on a different environment than the workspace owner', async () => {
    getOwner.mockReturnValue({
      kind: 'runtime',
      environmentId: 'env-a',
      executionHostId: 'runtime:env-a'
    })
    await expect(findUniqueWorkspaceFileByName(scope, 'logic.md')).resolves.toBeNull()
    expect(listFiles).not.toHaveBeenCalled()
    expect(searchPaths).not.toHaveBeenCalled()
  })

  it('searches the owning environment, never this machine, for a runtime owner', async () => {
    getOwner.mockReturnValue({
      kind: 'runtime',
      environmentId: 'env-a',
      executionHostId: 'runtime:env-a'
    })
    captureGuard.mockReturnValue({
      route: { target: { kind: 'environment', environmentId: 'env-a' } },
      assertCurrent
    })
    searchPaths.mockResolvedValue({ files: ['docs/logic.md'], truncated: false })
    await expect(
      findUniqueWorkspaceFileByName({ ...scope, runtimeEnvironmentId: 'env-a' }, 'logic.md')
    ).resolves.toBe('docs/logic.md')
    expect(searchPaths).toHaveBeenCalledWith(
      expect.objectContaining({ target: { kind: 'environment', environmentId: 'env-a' } }),
      expect.objectContaining({ query: 'logic.md', includeIgnored: false })
    )
    expect(listFiles).not.toHaveBeenCalled()
  })

  it('leaves the name as text when the owner changes while the lookup is in flight', async () => {
    listFiles.mockResolvedValue(['docs/logic.md'])
    assertCurrent.mockImplementation(() => {
      throw new Error('owner changed')
    })
    await expect(findUniqueWorkspaceFileByName(scope, 'logic.md')).resolves.toBeNull()
  })

  it('leaves the name as text when the host cannot list', async () => {
    listFiles.mockRejectedValue(new Error('offline'))
    await expect(findUniqueWorkspaceFileByName(scope, 'logic.md')).resolves.toBeNull()
  })
})
