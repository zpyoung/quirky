import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { handlers, store, realpathMock, resetFilesystemIpcMocks } from './filesystem-test-harness'

vi.mock('electron', async () => (await import('./filesystem-test-harness')).electronMock)
vi.mock('fs/promises', async () => (await import('./filesystem-test-harness')).fsPromisesMock)
vi.mock(
  '../crash-reporting/crash-breadcrumb-store',
  async () => (await import('./filesystem-test-harness')).crashBreadcrumbMock
)
vi.mock('../git/worktree', async () => (await import('./filesystem-test-harness')).gitWorktreeMock)
vi.mock(
  '../providers/ssh-filesystem-dispatch',
  async () => (await import('./filesystem-test-harness')).sshFilesystemDispatchMock
)

import { registerFilesystemHandlers } from './filesystem'
import { invalidateAuthorizedRootsCache } from './registered-worktree-roots-cache'

describe('local reads under a registered folder alias', () => {
  beforeEach(() => {
    resetFilesystemIpcMocks()
    // Reset module-level auth cache so each test starts with a fresh dirty
    // flag — prevents stale worktree data from a prior test's cache rebuild.
    invalidateAuthorizedRootsCache()
  })

  it('reads through a registered alias folder and rejects child symlink escapes', async () => {
    const alias = path.resolve('/alias-folder')
    const canonical = path.resolve('/canonical-folder')
    const outside = path.resolve('/outside/secret.md')
    const folderStore = {
      ...store,
      getFolderWorkspaces: () => [{ id: 'folder', folderPath: alias, projectGroupId: 'group' }]
    }
    realpathMock.mockImplementation(async (target: string) =>
      target === path.join(alias, 'escape.md')
        ? outside
        : target === alias || target.startsWith(alias + path.sep)
          ? canonical + target.slice(alias.length)
          : target
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This IPC fixture implements the store reads used by filesystem authorization.
    registerFilesystemHandlers(folderStore as never)
    await expect(
      handlers.get('fs:readFile')!(null, { filePath: path.join(alias, 'Target.md') })
    ).resolves.toEqual({ content: 'a'.repeat(10), isBinary: false })
    await expect(
      handlers.get('fs:stat')!(null, { filePath: path.join(alias, 'Target.md') })
    ).resolves.toHaveProperty('isDirectory', false)
    await expect(
      handlers.get('fs:readFile')!(null, { filePath: path.join(alias, 'escape.md') })
    ).rejects.toThrow('Access denied')
  })
})
