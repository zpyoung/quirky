import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  addTaskWorktree,
  auditedTreeHash,
  changedBetween,
  changedPaths,
  commitAudited,
  headOf,
  isClean,
  mergeNoFf,
  removeTaskWorktree
} from './scoped-worker-git'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function commitAll(cwd: string, message: string): void {
  git(cwd, ['add', '-A'])
  git(cwd, ['commit', '--no-verify', '-m', message])
}

let root = ''
let repo = ''
let worktreeDir = ''

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'scoped-worker-git-')))
  repo = join(root, 'repo')
  worktreeDir = join(root, 'worktrees')
  mkdirSync(repo)
  mkdirSync(worktreeDir)
  git(repo, ['init', '-b', 'main'])
  git(repo, ['config', 'user.name', 'Test'])
  git(repo, ['config', 'user.email', 'test@example.com'])
  git(repo, ['config', 'commit.gpgsign', 'false'])
  writeFileSync(join(repo, 'app.txt'), 'v1\n')
  writeFileSync(join(repo, 'old-name.txt'), 'rename me\n')
  commitAll(repo, 'init')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

async function newTask(name: string): Promise<string> {
  const path = join(worktreeDir, name)
  await addTaskWorktree(repo, path, `task/${name}`, 'main')
  return path
}

describe('addTaskWorktree', () => {
  it('creates a worktree on a new branch at the base commit', async () => {
    const path = await newTask('one')

    expect(git(path, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('task/one')
    expect(await headOf(path)).toBe(await headOf(repo))
  })
})

describe('changedPaths', () => {
  it('includes tracked edits and an untracked out-of-scope file, sorted and deduplicated', async () => {
    const path = await newTask('paths')
    writeFileSync(join(path, 'app.txt'), 'v2\n')
    mkdirSync(join(path, 'elsewhere'))
    writeFileSync(join(path, 'elsewhere', 'stray.txt'), 'stray\n')
    git(path, ['add', 'app.txt'])

    expect(await changedPaths(path, 'main')).toEqual(['app.txt', 'elsewhere/stray.txt'])
  })

  it('reports both the old and the new path of a rename', async () => {
    const path = await newTask('rename')
    renameSync(join(path, 'old-name.txt'), join(path, 'new-name.txt'))

    expect(await changedPaths(path, 'main')).toEqual(['new-name.txt', 'old-name.txt'])
  })

  it('reports a staged rename as both paths too', async () => {
    const path = await newTask('staged-rename')
    git(path, ['mv', 'old-name.txt', 'new-name.txt'])

    expect(await changedPaths(path, 'main')).toEqual(['new-name.txt', 'old-name.txt'])
  })

  it('keeps a path containing a newline as one entry', async () => {
    const path = await newTask('newline')
    writeFileSync(join(path, 'two\nlines.txt'), 'x\n')

    expect(await changedPaths(path, 'main')).toEqual(['two\nlines.txt'])
  })

  it('returns nothing for an untouched worktree', async () => {
    const path = await newTask('untouched')

    expect(await changedPaths(path, 'main')).toEqual([])
  })
})

describe('auditedTreeHash and commitAudited', () => {
  it('commits exactly the audited tree and leaves the worktree clean', async () => {
    const path = await newTask('audit')
    const scratch = join(root, 'scratch-index')
    writeFileSync(join(path, 'app.txt'), 'v2\n')
    writeFileSync(join(path, 'added.txt'), 'new\n')

    const tree = await auditedTreeHash(path, scratch)
    const result = await commitAudited(path, 'task work', tree)

    expect(result).toEqual({ commit: await headOf(path) })
    expect(git(path, ['rev-parse', 'HEAD^{tree}'])).toBe(tree)
    expect(await isClean(path)).toBe(true)
  })

  it('does not touch the worktree index', async () => {
    const path = await newTask('index-untouched')
    writeFileSync(join(path, 'app.txt'), 'v2\n')
    writeFileSync(join(path, 'added.txt'), 'new\n')

    await auditedTreeHash(path, join(root, 'scratch-index'))

    expect(git(path, ['diff', '--cached', '--name-only'])).toBe('')
    expect(git(path, ['status', '--porcelain', '--untracked-files=all']).split('\n')).toEqual([
      'M app.txt',
      '?? added.txt'
    ])
  })

  it('replaces a stale scratch index', async () => {
    const path = await newTask('stale-index')
    const scratch = join(root, 'scratch-index')
    writeFileSync(scratch, 'not an index')
    writeFileSync(join(path, 'app.txt'), 'v2\n')

    const tree = await auditedTreeHash(path, scratch)

    expect(tree).toMatch(/^[0-9a-f]{40,64}$/)
  })

  it('returns tree-mismatch when a file is written between hash and commit', async () => {
    const path = await newTask('mismatch')
    writeFileSync(join(path, 'app.txt'), 'v2\n')

    const tree = await auditedTreeHash(path, join(root, 'scratch-index'))
    writeFileSync(join(path, 'late.txt'), 'sneaked in\n')

    expect(await commitAudited(path, 'task work', tree)).toEqual({ error: 'tree-mismatch' })
  })

  it('bypasses repo pre-commit hooks', async () => {
    const path = await newTask('hook')
    const hooks = join(repo, '.git', 'hooks')
    writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    writeFileSync(join(path, 'app.txt'), 'v2\n')

    const tree = await auditedTreeHash(path, join(root, 'scratch-index'))

    expect(await commitAudited(path, 'task work', tree)).toEqual({ commit: await headOf(path) })
  })
})

describe('mergeNoFf', () => {
  it('creates a merge commit with two parents', async () => {
    const path = await newTask('merge')
    writeFileSync(join(path, 'task.txt'), 'task\n')
    const tree = await auditedTreeHash(path, join(root, 'scratch-index'))
    await commitAudited(path, 'task work', tree)
    writeFileSync(join(repo, 'main-only.txt'), 'main\n')
    commitAll(repo, 'main moves')

    const result = await mergeNoFf(repo, 'task/merge')

    if ('error' in result) {
      throw new Error(`expected a merge commit, got ${result.error}`)
    }
    expect(result.mergeCommit).toBe(await headOf(repo))
    const parents = git(repo, ['rev-list', '--parents', '-n', '1', result.mergeCommit]).split(' ')
    expect(parents).toHaveLength(3)
  })

  it('returns conflict and leaves the tree clean when both sides edit the same line', async () => {
    const path = await newTask('conflict')
    writeFileSync(join(path, 'app.txt'), 'task side\n')
    const tree = await auditedTreeHash(path, join(root, 'scratch-index'))
    await commitAudited(path, 'task work', tree)
    writeFileSync(join(repo, 'app.txt'), 'main side\n')
    commitAll(repo, 'main edits app')
    const headBefore = await headOf(repo)

    expect(await mergeNoFf(repo, 'task/conflict')).toEqual({ error: 'conflict' })
    expect(git(repo, ['status', '--porcelain'])).toBe('')
    expect(await headOf(repo)).toBe(headBefore)
  })

  it('rethrows and aborts when only creating the merge commit fails', async () => {
    const path = await newTask('commit-fails')
    writeFileSync(join(path, 'task.txt'), 'task\n')
    const tree = await auditedTreeHash(path, join(root, 'scratch-index'))
    await commitAudited(path, 'task work', tree)
    writeFileSync(join(repo, 'main-only.txt'), 'main\n')
    commitAll(repo, 'main moves')
    const headBefore = await headOf(repo)
    git(repo, ['config', 'commit.gpgsign', 'true'])
    git(repo, ['config', 'gpg.program', 'false'])

    await expect(mergeNoFf(repo, 'task/commit-fails')).rejects.toThrow()

    expect(git(repo, ['status', '--porcelain'])).toBe('')
    expect(existsSync(join(repo, '.git', 'MERGE_HEAD'))).toBe(false)
    expect(await headOf(repo)).toBe(headBefore)
  })
})

describe('changedBetween', () => {
  it('returns an empty list for empty paths', async () => {
    const head = await headOf(repo)

    expect(await changedBetween(repo, head, head, [])).toEqual([])
  })

  it('returns only changed files that match the given paths', async () => {
    const before = await headOf(repo)
    writeFileSync(join(repo, 'app.txt'), 'v2\n')
    writeFileSync(join(repo, 'other.txt'), 'other\n')
    commitAll(repo, 'edit')
    const after = await headOf(repo)

    expect(await changedBetween(repo, before, after, ['app.txt', 'untouched.txt'])).toEqual([
      'app.txt'
    ])
  })
})

describe('removeTaskWorktree', () => {
  it('removes the worktree and its branch, and tolerates a second call', async () => {
    const path = await newTask('remove')
    writeFileSync(join(path, 'dirty.txt'), 'uncommitted\n')

    await removeTaskWorktree(repo, path, 'task/remove')
    await removeTaskWorktree(repo, path, 'task/remove')

    expect(existsSync(path)).toBe(false)
    expect(git(repo, ['branch', '--list', 'task/remove'])).toBe('')
  })

  it('keeps the branch when none is given', async () => {
    const path = await newTask('keep-branch')

    await removeTaskWorktree(repo, path, null)

    expect(git(repo, ['branch', '--list', 'task/keep-branch'])).toContain('task/keep-branch')
  })

  it('tolerates a worktree directory that was deleted out from under git', async () => {
    const path = await newTask('vanished')
    rmSync(path, { recursive: true, force: true })

    await removeTaskWorktree(repo, path, 'task/vanished')

    expect(git(repo, ['worktree', 'list', '--porcelain'])).not.toContain('vanished')
    expect(git(repo, ['branch', '--list', 'task/vanished'])).toBe('')
  })
})

describe('removeTaskWorktree with an absent branch', () => {
  it('tolerates a branch that does not exist', async () => {
    const path = await newTask('no-branch')
    git(repo, ['worktree', 'remove', '--force', path])
    git(repo, ['branch', '-D', 'task/no-branch'])

    await removeTaskWorktree(repo, path, 'task/no-branch')

    expect(git(repo, ['branch', '--list', 'task/no-branch'])).toBe('')
  })
})

describe('isClean and headOf', () => {
  it('reports untracked files as dirty', async () => {
    expect(await isClean(repo)).toBe(true)

    writeFileSync(join(repo, 'stray.txt'), 'x\n')

    expect(await isClean(repo)).toBe(false)
    expect(await headOf(repo)).toBe(git(repo, ['rev-parse', 'HEAD']))
  })
})
