import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getRemoteFileTarget } from './repo-remote-file-target'

describe('getRemoteFileTarget', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function createRepo(): { git: (...args: string[]) => string; repoPath: string } {
    const repoPath = mkdtempSync(join(tmpdir(), 'quirky-remote-file-target-'))
    tempPaths.push(repoPath)
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: repoPath, encoding: 'utf8' })
    git('init', '--quiet', '-b', 'main')
    git('config', 'user.name', 'Quirky Test')
    git('config', 'user.email', 'quirky@example.test')
    git('config', 'commit.gpgSign', 'false')
    git('remote', 'add', 'origin', 'git@github.com:Org/Repo.git')
    writeFileSync(join(repoPath, 'a.txt'), 'one\n')
    git('add', 'a.txt')
    git('commit', '-m', 'one')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    return { git, repoPath }
  }

  it('links the HEAD commit once a hosted remote has it', async () => {
    const { git, repoPath } = createRepo()
    const sha = git('rev-parse', 'HEAD').trim()

    await expect(getRemoteFileTarget(repoPath)).resolves.toEqual({
      remoteUrl: 'git@github.com:Org/Repo.git',
      ref: sha
    })
  })

  it('links the tracked remote branch while HEAD is unpublished, else the default branch', async () => {
    const { git, repoPath } = createRepo()
    git('checkout', '--quiet', '-b', 'feature')
    git('update-ref', 'refs/remotes/origin/feature', 'HEAD')
    git('config', 'branch.feature.remote', 'origin')
    git('config', 'branch.feature.merge', 'refs/heads/feature')
    writeFileSync(join(repoPath, 'a.txt'), 'two\n')
    git('commit', '-am', 'two')

    await expect(getRemoteFileTarget(repoPath)).resolves.toEqual({
      remoteUrl: 'git@github.com:Org/Repo.git',
      ref: 'feature'
    })

    git('config', '--unset', 'branch.feature.merge')
    await expect(getRemoteFileTarget(repoPath)).resolves.toEqual({
      remoteUrl: 'git@github.com:Org/Repo.git',
      ref: 'main'
    })
  })

  it('returns null for a folder that is not a git repository', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'quirky-remote-file-target-folder-'))
    tempPaths.push(folder)

    await expect(getRemoteFileTarget(folder)).resolves.toBeNull()
  })
})
