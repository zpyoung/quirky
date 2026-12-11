import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as operationLock from '../../../shared/git-operation-lock'
import { detectConflictOperation } from './git-conflict-operation'
import { readGitPausedOperation, updateGitPausedOperation } from './git-paused-operation'

async function withDivergedRepo(
  exercise: (repo: string, git: (args: string[]) => string) => Promise<void>
) {
  const repo = await mkdtemp(join(tmpdir(), 'quirky-paused-git-'))
  const git = (args: string[]): string =>
    execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' }
    }).trim()
  try {
    git(['init', '-q'])
    git(['config', 'user.name', 'Fixture Author'])
    git(['config', 'user.email', 'author@example.invalid'])
    git(['config', 'commit.gpgSign', 'false'])
    await writeFile(join(repo, 'file.txt'), 'base\n')
    git(['add', 'file.txt'])
    git(['commit', '-qm', 'base'])
    const base = git(['rev-parse', 'HEAD'])
    for (const branch of ['incoming', 'topic']) {
      git(['checkout', '-qb', branch, base])
      await writeFile(join(repo, 'file.txt'), `${branch}\n`)
      git(['commit', '-qam', branch])
    }
    await exercise(repo, git)
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
}

it('continues the same rebase only after the remaining conflicts are staged', async () => {
  await withDivergedRepo(async (repo, git) => {
    expect(() => git(['rebase', 'incoming'])).toThrow()
    const operation = await readGitPausedOperation(repo)
    if (operation?.kind !== 'rebase') {
      throw new Error('Expected a paused rebase')
    }
    await expect(updateGitPausedOperation(repo, { action: 'continue', operation })).rejects.toThrow(
      'remaining conflicts'
    )
    await writeFile(join(repo, 'file.txt'), 'resolved\n')
    git(['add', 'file.txt'])
    await updateGitPausedOperation(repo, { action: 'continue', operation })
    expect(await readGitPausedOperation(repo)).toBeNull()
    expect(git(['rev-parse', 'HEAD^'])).toBe(git(['rev-parse', 'incoming']))
    expect(git(['show', 'HEAD:file.txt'])).toBe('resolved')
  })
})

it('offers an explicit skip for an empty replay and rejects it if the checkout becomes dirty', async () => {
  await withDivergedRepo(async (repo, git) => {
    expect(() => git(['rebase', '--apply', 'incoming'])).toThrow()
    const operation = await readGitPausedOperation(repo)
    if (operation?.kind !== 'rebase') {
      throw new Error('Expected a paused rebase')
    }
    git(['checkout', '--ours', '--', 'file.txt'])
    git(['add', '--', 'file.txt'])
    const outcome = await updateGitPausedOperation(repo, {
      action: 'continue',
      operation,
      reportOutcome: true
    })
    if (outcome?.kind !== 'empty-replay') {
      throw new Error('Expected an empty replay')
    }
    const skip = {
      action: 'skip-empty-rebase',
      operation: outcome.operation,
      replayOid: outcome.replayOid
    } as const
    await writeFile(join(repo, 'file.txt'), 'new working edit\n')
    await expect(updateGitPausedOperation(repo, skip)).rejects.toThrow('operation changed')
    expect(await readFile(join(repo, 'file.txt'), 'utf8')).toBe('new working edit\n')
    await writeFile(join(repo, 'file.txt'), 'incoming\n')
    await updateGitPausedOperation(repo, skip)
    expect(await readGitPausedOperation(repo)).toBeNull()
    expect(git(['rev-parse', 'HEAD'])).toBe(git(['rev-parse', 'incoming']))
  })
})

it('reports restored autostash conflicts after the rebase is no longer paused', async () => {
  await withDivergedRepo(async (repo, git) => {
    git(['checkout', 'incoming'])
    await writeFile(join(repo, 'draft.txt'), 'incoming draft\n')
    git(['add', '--', 'draft.txt'])
    git(['commit', '-qm', 'add upstream draft'])
    git(['checkout', 'topic'])
    await writeFile(join(repo, 'draft.txt'), 'topic draft\n')
    git(['add', '--', 'draft.txt'])
    expect(() => git(['rebase', '--merge', '--autostash', 'incoming'])).toThrow()
    const operation = await readGitPausedOperation(repo)
    if (operation?.kind !== 'rebase') {
      throw new Error('Expected a paused rebase')
    }
    await writeFile(join(repo, 'file.txt'), 'resolved\n')
    git(['add', '--', 'file.txt'])
    await expect(
      updateGitPausedOperation(repo, { action: 'continue', operation, reportOutcome: true })
    ).resolves.toMatchObject({ kind: 'autostash-conflict' })
    expect(await readGitPausedOperation(repo)).toBeNull()
    expect(git(['diff', '--name-only', '--diff-filter=U'])).toBe('draft.txt')
    expect(git(['show', 'stash@{0}:draft.txt'])).toBe('topic draft')
  })
})

it('marks an exact working file resolved and completes the same merge', async () => {
  await withDivergedRepo(async (repo, git) => {
    expect(() => git(['merge', 'incoming'])).toThrow()
    const operation = await readGitPausedOperation(repo)
    if (operation?.kind !== 'merge') {
      throw new Error('Expected a paused merge')
    }
    await expect(
      updateGitPausedOperation(repo, { action: 'mark-resolved', operation, path: 'file.txt' })
    ).rejects.toThrow('remaining conflict markers')
    expect(git(['ls-files', '-u'])).toContain('file.txt')
    await rm(join(repo, 'file.txt'))
    await expect(
      updateGitPausedOperation(repo, { action: 'mark-resolved', operation, path: 'file.txt' })
    ).rejects.toThrow('working file is missing')
    await writeFile(join(repo, 'file.txt'), 'resolved with trailing space \n')
    await updateGitPausedOperation(repo, { action: 'mark-resolved', operation, path: 'file.txt' })
    await expect(
      updateGitPausedOperation(repo, { action: 'mark-resolved', operation, path: 'file.txt' })
    ).rejects.toThrow('no longer has an unresolved conflict')
    await updateGitPausedOperation(repo, { action: 'continue', operation })
    expect(git(['rev-parse', 'HEAD^2'])).toBe(git(['rev-parse', 'incoming']))
    expect(git(['show', 'HEAD:file.txt'])).toBe('resolved with trailing space')
  })
})

it('keeps rebase recovery when a replayed merge also has MERGE_HEAD', async () => {
  await withDivergedRepo(async (repo, git) => {
    expect(() => git(['rebase', 'incoming'])).toThrow()
    const operation = await readGitPausedOperation(repo)
    await writeFile(join(repo, '.git', 'MERGE_HEAD'), `${git(['rev-parse', 'incoming'])}\n`)

    expect(await detectConflictOperation(repo)).toBe('rebase')
    expect(await readGitPausedOperation(repo)).toEqual(operation)
  })
})

it('refuses Abort for a replacement rebase even when it has the same original HEAD', async () => {
  await withDivergedRepo(async (repo, git) => {
    expect(() => git(['rebase', 'incoming'])).toThrow()
    const operation = await readGitPausedOperation(repo)
    if (operation?.kind !== 'rebase') {
      throw new Error('Expected a paused rebase')
    }
    git(['rebase', '--abort'])
    expect(() => git(['rebase', 'incoming'])).toThrow()
    await expect(updateGitPausedOperation(repo, { action: 'abort', operation })).rejects.toThrow(
      'operation changed'
    )
    expect(git(['ls-files', '-u'])).toContain('file.txt')
  })
})

it.each(['keep-file', 'accept-deletion'] as const)(
  'resolves a cherry-pick delete/modify conflict with %s',
  async (action) => {
    await withDivergedRepo(async (repo, git) => {
      git(['rm', 'file.txt'])
      git(['commit', '-qm', 'delete file'])
      expect(() => git(['cherry-pick', 'incoming'])).toThrow()
      const operation = await readGitPausedOperation(repo)
      if (operation?.kind !== 'cherry-pick') {
        throw new Error('Expected a paused cherry-pick')
      }
      if (action === 'keep-file') {
        await rm(join(repo, 'file.txt'))
      }
      await updateGitPausedOperation(repo, { action, operation, path: 'file.txt' })
      expect(git(['ls-files', '-u'])).toBe('')
      if (action === 'keep-file') {
        expect(await readFile(join(repo, 'file.txt'), 'utf8')).toBe('incoming\n')
        expect(git(['show', ':file.txt'])).toBe('incoming')
      } else {
        expect(git(['ls-files', 'file.txt'])).toBe('')
        await expect(readFile(join(repo, 'file.txt'), 'utf8')).rejects.toMatchObject({
          code: 'ENOENT'
        })
      }
    })
  }
)

it.each(['continue', 'abort'] as const)('can %s a conflicted revert', async (action) => {
  await withDivergedRepo(async (repo, git) => {
    const commitToRevert = git(['rev-parse', 'HEAD'])
    await writeFile(join(repo, 'file.txt'), 'later change\n')
    git(['commit', '-qam', 'later change'])
    const originalHead = git(['rev-parse', 'HEAD'])
    expect(() => git(['revert', '--no-edit', commitToRevert])).toThrow()
    const operation = await readGitPausedOperation(repo)
    expect(await detectConflictOperation(repo)).toBe('revert')
    if (operation?.kind !== 'revert') {
      throw new Error('Expected a paused revert')
    }
    if (action === 'continue') {
      await writeFile(join(repo, 'file.txt'), 'reverted with resolution\n')
      git(['add', 'file.txt'])
    }
    await updateGitPausedOperation(repo, { action, operation })
    expect(await detectConflictOperation(repo)).toBe('unknown')
    expect(git(['ls-files', '-u'])).toBe('')
    if (action === 'continue') {
      expect(git(['rev-parse', 'HEAD^'])).toBe(originalHead)
      expect(git(['show', 'HEAD:file.txt'])).toBe('reverted with resolution')
    } else {
      expect(git(['rev-parse', 'HEAD'])).toBe(originalHead)
      expect(await readFile(join(repo, 'file.txt'), 'utf8')).toBe('later change\n')
    }
  })
})

it('refuses Accept deletion when the user edited the file during a rebase', async () => {
  await withDivergedRepo(async (repo, git) => {
    git(['checkout', 'incoming'])
    git(['rm', 'file.txt'])
    git(['commit', '-qm', 'delete on base'])
    git(['checkout', 'topic'])
    expect(() => git(['rebase', 'incoming'])).toThrow()
    const operation = await readGitPausedOperation(repo)
    if (operation?.kind !== 'rebase') {
      throw new Error('Expected a paused rebase')
    }
    expect(git(['show', ':3:file.txt'])).toBe('topic')
    await writeFile(join(repo, 'file.txt'), 'my conflict edits\n')
    const index = git(['ls-files', '-u'])
    await expect(
      updateGitPausedOperation(repo, {
        action: 'accept-deletion',
        operation,
        path: 'file.txt'
      })
    ).rejects.toThrow('working file differs')
    expect(await readFile(join(repo, 'file.txt'), 'utf8')).toBe('my conflict edits\n')
    expect(git(['ls-files', '-u'])).toBe(index)
  })
})

it('checks the run only after a competing checkout releases the Git directory lock', async () => {
  await withDivergedRepo(async (repo, git) => {
    expect(() => git(['rebase', 'incoming'])).toThrow()
    const operation = await readGitPausedOperation(repo)
    if (operation?.kind !== 'rebase') {
      throw new Error('Expected a paused rebase')
    }
    const runWithLock = operationLock.runWithGitOperationLock
    const { promise: acquired, resolve: markAcquired } = Promise.withResolvers<void>()
    const { promise: release, resolve: unlock } = Promise.withResolvers<void>()
    const holder = runWithLock(join(repo, '.git'), undefined, () => {
      markAcquired()
      return release
    })
    await acquired
    const { promise: attempted, resolve: markAttempted } = Promise.withResolvers<void>()
    const spy = vi
      .spyOn(operationLock, 'runWithGitOperationLock')
      .mockImplementation((key, signal, run) => {
        markAttempted()
        return runWithLock(key, signal, run)
      })
    const abort = updateGitPausedOperation(repo, { action: 'abort', operation }).then(
      () => ({ error: null }),
      (error: unknown) => ({ error })
    )
    try {
      await Promise.race([
        attempted,
        abort.then(() => {
          throw new Error('Abort did not wait for the checkout lock')
        })
      ])
      git(['rebase', '--abort'])
      expect(() => git(['rebase', 'incoming'])).toThrow()
    } finally {
      unlock()
      await holder
      spy.mockRestore()
    }
    expect((await abort).error).toMatchObject({
      message: expect.stringContaining('operation changed')
    })
    expect(git(['ls-files', '-u'])).toContain('file.txt')
  })
})
