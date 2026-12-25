import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID, toSshExecutionHostId } from '../../shared/execution-host'
import { folderWorkspaceRepoId } from '../../shared/folder-workspace-worktree'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
import { resolveWorktreeHostRouting } from '../runtime/worktree-launch-host-repo'
import { ensureLoopNotesFile } from './loop-notes-file'
import { resolveLoopTargets } from './registration'

vi.mock('../runtime/worktree-launch-host-repo', () => ({
  resolveWorktreeHostRouting: vi.fn(() => ({
    kind: 'resolved',
    hostId: toSshExecutionHostId('target-1')
  }))
}))

const runtime = {
  showManagedWorktree: async () => ({ repoId: 'repo-1', path: '/work' })
}
const store = {
  getRepo: () => undefined,
  getRepos: () => []
}

describe('resolveLoopTargets for SSH worktrees', () => {
  // this process serves no ssh: provider; a managed remote host runs its own loop service
  it('refuses an ssh: host with the not-served error', async () => {
    const targets = resolveLoopTargets(runtime, store, 'repo-1::/work')
    await expect(targets).rejects.toBeInstanceOf(SshHostNotServedError)
    await expect(targets).rejects.toMatchObject({ connectionId: 'target-1' })
  })
})

describe('resolveLoopTargets for folder workspaces', () => {
  const folders: string[] = []
  afterEach(() => folders.splice(0).forEach((path) => rmSync(path, { recursive: true })))

  async function targetsOfFolder(prepare: (path: string) => void = () => undefined) {
    vi.mocked(resolveWorktreeHostRouting).mockReturnValueOnce({
      kind: 'resolved',
      hostId: LOCAL_EXECUTION_HOST_ID,
      repo: null
    })
    const path = mkdtempSync(join(tmpdir(), 'quirky-loop-folder-'))
    folders.push(path)
    prepare(path)
    const showManagedWorktree = async () => ({ repoId: folderWorkspaceRepoId('group-1'), path })
    return resolveLoopTargets({ showManagedWorktree }, store, 'folder:f1')
  }

  it('can start a loop in a folder without Git', async () => {
    const { workspace } = await targetsOfFolder()
    expect(workspace).toMatchObject({ kind: 'folder', runGit: null })
    await expect(ensureLoopNotesFile(workspace, 'nightly')).resolves.toBeDefined()
  })

  it('still uses Git in a folder that is a repository', async () => {
    const { workspace } = await targetsOfFolder((cwd) =>
      execFileSync('git', ['init', '-q'], { cwd })
    )
    expect(workspace.kind).toBe('git')
  })
})
