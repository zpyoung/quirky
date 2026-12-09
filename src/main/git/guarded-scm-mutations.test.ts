import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runGitGraphCommitAction, switchGitScmBranch } from './guarded-scm-mutations'

async function withCheckout(
  exercise: (cwd: string, git: (args: string[]) => string) => Promise<void>
) {
  const cwd = await mkdtemp(join(tmpdir(), 'quirky-scm-guard-'))
  const git = (args: string[]): string =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' }
    }).trim()
  try {
    git(['init', '-q'])
    git(['symbolic-ref', 'HEAD', 'refs/heads/main'])
    git(['config', 'user.name', 'Fixture Author'])
    git(['config', 'user.email', 'author@example.invalid'])
    git(['config', 'commit.gpgSign', 'false'])
    await writeFile(join(cwd, 'file.txt'), 'base\n')
    git(['add', 'file.txt'])
    git(['commit', '-qm', 'base'])
    git(['branch', 'topic'])
    await exercise(cwd, git)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

it('leaves the branch and file untouched when Git itself could carry an uncommitted edit over', async () => {
  await withCheckout(async (cwd, git) => {
    await writeFile(join(cwd, 'file.txt'), 'do not carry me\n')
    await expect(switchGitScmBranch(cwd, 'topic', 'local')).rejects.toThrow('uncommitted changes')
    await expect(switchGitScmBranch(cwd, 'new-branch', 'create')).rejects.toThrow(
      'uncommitted changes'
    )
    expect(git(['symbolic-ref', '--short', 'HEAD'])).toBe('main')
    expect(git(['branch', '--list', 'new-branch'])).toBe('')
    expect(await readFile(join(cwd, 'file.txt'), 'utf8')).toBe('do not carry me\n')
  })
})

it('refuses branch creation in a clean paused merge', async () => {
  await withCheckout(async (cwd, git) => {
    const base = git(['rev-parse', 'HEAD'])
    git(['checkout', '-q', 'topic'])
    git(['commit', '--allow-empty', '-qm', 'merge candidate'])
    git(['checkout', '-q', 'main'])
    git(['merge', '--no-ff', '--no-commit', 'topic'])
    expect(git(['status', '--porcelain'])).toBe('')
    await expect(switchGitScmBranch(cwd, 'new-branch', 'create')).rejects.toThrow(
      'operation in progress'
    )
    expect(git(['rev-parse', 'HEAD'])).toBe(base)
    expect(git(['rev-parse', 'MERGE_HEAD'])).toBe(git(['rev-parse', 'topic']))
  })
})

it('protects detached commits until branch creation makes them reachable', async () => {
  await withCheckout(async (cwd, git) => {
    const base = git(['rev-parse', 'HEAD'])
    await runGitGraphCommitAction(cwd, base, 'detach')
    git(['commit', '--allow-empty', '-qm', 'detached change'])
    const detached = git(['rev-parse', 'HEAD'])
    await expect(switchGitScmBranch(cwd, 'topic', 'local')).rejects.toThrow('keep the commits')
    expect(git(['rev-parse', 'HEAD'])).toBe(detached)
    await switchGitScmBranch(cwd, 'rescue', 'create')
    await switchGitScmBranch(cwd, 'topic', 'local')
    expect(git(['symbolic-ref', '--short', 'HEAD'])).toBe('topic')
    expect(git(['rev-parse', 'rescue'])).toBe(detached)
  })
})
