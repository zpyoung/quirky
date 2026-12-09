import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getBranchCompare } from './source-control/branch-compare'
import { settledBranchChangeListCache } from './source-control/branch-change-list-cache'

// Stamps include ctime, which cannot be backdated; waiting out the racy-write margin makes inputs provable.
const RACY_WRITE_MARGIN_MS = 2_100
const savedEnv = {
  GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME
}
let root = ''

function git(repo: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, RACY_WRITE_MARGIN_MS))
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'quirky-branch-change-list-')))
  // Isolate from the developer's global config, whose recent edits would make stamps unprovable.
  process.env.GIT_CONFIG_GLOBAL = path.join(root, 'gitconfig')
  process.env.XDG_CONFIG_HOME = path.join(root, 'xdg')
  await writeFile(process.env.GIT_CONFIG_GLOBAL, '')
})

afterEach(async () => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = value
    }
  }
  await rm(root, { recursive: true, force: true })
})

describe('branch compare changed-files reuse', () => {
  it('reuses the list until worktree attributes or diff config change its numstat', async () => {
    const repo = path.join(root, 'repo')
    await mkdir(path.join(repo, 'docs'), { recursive: true })
    git(repo, ['init', '-q', '-b', 'base'])
    git(repo, ['config', 'user.email', 'test@example.com'])
    git(repo, ['config', 'user.name', 'Test User'])
    git(repo, ['config', 'commit.gpgSign', 'false'])
    await writeFile(path.join(repo, 'docs', 'notes.txt'), 'a\n')
    git(repo, ['add', '.'])
    git(repo, ['commit', '-qm', 'base'])
    git(repo, ['checkout', '-qb', 'feature'])
    await writeFile(path.join(repo, 'docs', 'notes.txt'), 'a\nb\n')
    git(repo, ['commit', '-qam', 'feature'])
    const nestedAttributes = path.join(repo, 'docs', '.gitattributes')
    await settle()

    const counted = [{ path: 'docs/notes.txt', status: 'modified', added: 1, removed: 0 }]
    const binary = [{ path: 'docs/notes.txt', status: 'modified' }]
    expect((await getBranchCompare(repo, 'base')).entries).toEqual(counted)
    const hitsBefore = settledBranchChangeListCache.stats().hits
    expect((await getBranchCompare(repo, 'base')).entries).toEqual(counted)
    expect(settledBranchChangeListCache.stats().hits).toBe(hitsBefore + 1)

    await writeFile(nestedAttributes, '*.txt -diff\n')
    await settle()
    expect((await getBranchCompare(repo, 'base')).entries).toEqual(binary)

    await writeFile(nestedAttributes, '*.txt diff=prose\n')
    await settle()
    expect((await getBranchCompare(repo, 'base')).entries).toEqual(counted)

    git(repo, ['config', 'diff.prose.binary', 'true'])
    await settle()
    expect((await getBranchCompare(repo, 'base')).entries).toEqual(binary)
  }, 30_000)
})
