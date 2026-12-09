import { mkdir, readFile, rm, unlink, utimes, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@quirky/process-host'
import { isMissingGitBlobPath } from '../../../shared/git-blob-absence'
import { readGitBlobAtIndexPath } from './git-blob-read'
import { getBranchDiff } from './branch-diff'
import { getCommitDiff } from './commit-diff'
import { getDiff } from './file-diff'
import { invalidateGitReadCaches, settledDiffCache } from './git-read-cache-invalidation'
import { readWorktreeDiffStamp } from './worktree-diff-stamp'

function gitInit(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'pipe' })
}

function gitCommit(dir: string, message: string): void {
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'pipe' })
  execFileSync('git', ['commit', '-m', message, '--allow-empty'], { cwd: dir, stdio: 'pipe' })
}

describe('real Git missing paths and failed blob reads', () => {
  let repo: string

  beforeEach(() => {
    repo = mkdtempSync(path.join(tmpdir(), 'quirky-real-git-'))
    gitInit(repo)
    invalidateGitReadCaches()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    invalidateGitReadCaches()
    await rm(repo, { recursive: true, force: true })
  })

  async function git(args: string[], input?: string): Promise<string> {
    const result = await runProcess({ program: 'git', args, cwd: repo, input })
    expect(result.code, result.stderr).toBe(0)
    return result.stdout
  }

  function diff(staged = false): Promise<unknown> {
    return getDiff(repo, 'file.txt', staged)
  }

  it('does not substitute HEAD for a corrupt index blob', async () => {
    await writeFile(path.join(repo, 'file.txt'), 'committed\n')
    gitCommit(repo, 'initial')
    await writeFile(path.join(repo, 'file.txt'), 'staged\n')
    await git(['add', 'file.txt'])
    const oid = (await git(['rev-parse', ':file.txt'])).trim()
    await writeFile(path.join(repo, 'file.txt'), 'working\n')
    const old = new Date(Date.now() - 10_000)
    await Promise.all(
      ['.git/index', 'file.txt'].map((file) => utimes(path.join(repo, file), old, old))
    )
    // ctime cannot be backdated, so move the clock past the racy-write margin instead.
    const realNow = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => realNow + 10_000)
    const before = await readWorktreeDiffStamp(repo, 'file.txt', true)
    await unlink(path.join(repo, '.git', 'objects', oid.slice(0, 2), oid.slice(2)))
    expect(await readGitBlobAtIndexPath(repo, 'file.txt')).toMatchObject({
      exists: false,
      failed: true
    })

    expect(await diff()).toMatchObject({ originalContent: '', modifiedContent: 'working\n' })
    expect(settledDiffCache.stats().entries).toBe(0)
    await git(['hash-object', '-w', '--stdin'], 'staged\n')
    const after = await readWorktreeDiffStamp(repo, 'file.txt', true)
    expect(after?.value).toBe(before?.value)

    expect(await diff()).toMatchObject({
      originalContent: 'staged\n',
      modifiedContent: 'working\n'
    })
    expect(settledDiffCache.stats().entries).toBe(1)
  })

  it('retains added paths on an unborn branch', async () => {
    await writeFile(path.join(repo, 'file.txt'), 'new file\n')
    await git(['add', 'file.txt'])
    expect(await diff(true)).toMatchObject({
      originalContent: '',
      modifiedContent: 'new file\n'
    })
  })

  it('retains additions absent from a valid HEAD tree', async () => {
    await writeFile(path.join(repo, 'seed.txt'), 'seed\n')
    gitCommit(repo, 'initial')
    await writeFile(path.join(repo, 'file.txt'), 'new file\n')
    await git(['add', 'file.txt'])
    expect(await diff(true)).toMatchObject({
      originalContent: '',
      modifiedContent: 'new file\n'
    })
  })

  it('recognizes actual index and tree absence without accepting corrupt objects', async () => {
    await writeFile(path.join(repo, 'seed.txt'), 'seed\n')
    gitCommit(repo, 'initial')
    const names = ['file.txt', ...(process.platform === 'win32' ? [] : ["quote' and\nnewline.txt"])]
    for (const filePath of names) {
      for (const presentOnDisk of [false, true]) {
        if (presentOnDisk) {
          await writeFile(path.join(repo, filePath), 'untracked\n')
        }
        for (const oid of [undefined, 'HEAD']) {
          const result = await runProcess({
            program: 'git',
            args: ['show', '--end-of-options', `${oid ?? ''}:${filePath}`],
            cwd: repo
          })
          expect(
            isMissingGitBlobPath({ code: result.code, stderr: result.stderr }, filePath, oid)
          ).toBe(true)
        }
      }
    }
    expect(await readFile(path.join(repo, 'seed.txt'), 'utf8')).toBe('seed\n')
  })

  it('reads an added glob-named path as new instead of falling back to the HEAD commit', async () => {
    await writeFile(path.join(repo, 'seed.txt'), 'seed\n')
    gitCommit(repo, 'initial')
    await git(['config', 'core.quotepath', 'false'])
    const globPath = 'app/[id]/page.txt'
    await mkdir(path.join(repo, 'app', '[id]'), { recursive: true })
    await writeFile(path.join(repo, globPath), 'page\n')
    await git(['add', '--', globPath])
    expect(await getDiff(repo, globPath, true)).toMatchObject({
      originalContent: '',
      modifiedContent: 'page\n'
    })
  })

  it('shows textconv output for a path whose diff driver sets one', async () => {
    await writeFile(path.join(repo, 'seed.txt'), 'seed\n')
    gitCommit(repo, 'initial')
    await git(['config', 'diff.upper.textconv', 'sed s/secret/SECRET/'])
    await writeFile(path.join(repo, '.gitattributes'), '*.sec diff=upper\n')
    await writeFile(path.join(repo, 'file.sec'), 'secret\n')
    await git(['add', '--', 'file.sec', '.gitattributes'])
    expect(await getDiff(repo, 'file.sec', true)).toMatchObject({
      kind: 'text',
      modifiedContent: 'SECRET\n'
    })
  })

  it('throws for a compared commit Git cannot read and shows a gitlink pointer', async () => {
    await writeFile(path.join(repo, 'file.txt'), 'one\n')
    gitCommit(repo, 'initial')
    const base = (await git(['rev-parse', 'HEAD'])).trim()
    const pointer = '1'.repeat(40)
    await git(['update-index', '--add', '--cacheinfo', `160000,${pointer},sub`])
    await git(['commit', '-m', 'add gitlink'])
    const head = (await git(['rev-parse', 'HEAD'])).trim()

    expect(
      await getBranchDiff(repo, { mergeBase: base, headOid: head, filePath: 'sub' })
    ).toMatchObject({
      originalContent: '',
      modifiedContent: `Subproject commit ${pointer}\n`
    })
    await expect(
      getCommitDiff(repo, { commitOid: '2'.repeat(40), parentOid: base, filePath: 'file.txt' })
    ).rejects.toThrow('Git could not read file.txt at')
  })

  it('compares a staged rename against its HEAD source', async () => {
    await writeFile(path.join(repo, 'old.txt'), 'one\ntwo\nthree\n')
    gitCommit(repo, 'initial')
    await git(['mv', 'old.txt', 'new.txt'])
    await writeFile(path.join(repo, 'new.txt'), 'one\nTWO\nthree\n')
    await git(['add', 'new.txt'])

    expect(await getDiff(repo, 'new.txt', true, false, { oldPath: 'old.txt' })).toMatchObject({
      originalContent: 'one\ntwo\nthree\n',
      modifiedContent: 'one\nTWO\nthree\n'
    })
  })
})
