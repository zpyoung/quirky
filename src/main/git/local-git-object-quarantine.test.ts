import { describe, expect, it, vi } from 'vitest'
import type * as GitObjectQuarantineModule from '../../shared/git-object-quarantine'
import type { GitObjectQuarantine, GitObjectsDirectory } from '../../shared/git-object-quarantine'
import { inheritedLocalObjectStore, localGitObjectsDirectory } from './local-git-object-quarantine'

const { readRepoCommonDirFromGitMock } = vi.hoisted(() => ({
  readRepoCommonDirFromGitMock: vi.fn()
}))

vi.mock('./worktree-list-reader', () => ({
  readRepoCommonDirFromGit: readRepoCommonDirFromGitMock
}))
vi.mock('../../shared/git-object-quarantine', async (importOriginal) => ({
  ...(await importOriginal<typeof GitObjectQuarantineModule>()),
  // Why: hands the resolved objects dir straight to the command; these tests pin routing, not disk.
  createGitObjectQuarantine: (
    resolve: () => Promise<GitObjectsDirectory | undefined>
  ): GitObjectQuarantine => ({
    run: async (command) => {
      const objects = await resolve()
      return command(
        objects
          ? {
              GIT_OBJECT_DIRECTORY: `${objects.gitPath}/scratch`,
              GIT_ALTERNATE_OBJECT_DIRECTORIES: objects.gitPath
            }
          : undefined
      )
    }
  })
}))

describe('localGitObjectsDirectory', () => {
  it('names the objects directory under the common dir', () => {
    expect(localGitObjectsDirectory('/Users/me/repo/.git')).toEqual({
      hostPath: '/Users/me/repo/.git/objects',
      gitPath: '/Users/me/repo/.git/objects'
    })
  })
})

describe('inheritedLocalObjectStore', () => {
  const ALTERNATES = { GIT_ALTERNATE_OBJECT_DIRECTORIES: '/shared/objects' }

  it('passes native Git’s inherited alternates on and refuses an inherited object dir', () => {
    expect(inheritedLocalObjectStore(ALTERNATES)).toEqual({
      inheritedAlternates: '/shared/objects'
    })
    expect(inheritedLocalObjectStore({ GIT_OBJECT_DIRECTORY: '/objects' })).toBeUndefined()
  })
})
