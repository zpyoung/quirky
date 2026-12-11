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
    expect(git(['symbolic-ref', '--short', 'HEAD'])).toBe('main')
    expect(await readFile(join(cwd, 'file.txt'), 'utf8')).toBe('do not carry me\n')
  })
})

it('refuses a clean checkout switch while its workspace has an active agent', async () => {
  await withCheckout(async (cwd, git) => {
    const oid = git(['rev-parse', 'HEAD'])
    let agentWorking = true
    const switchBranch = () =>
      switchGitScmBranch(
        cwd,
        'topic',
        'local',
        {
          assertCheckoutIdle: async () => {
            if (agentWorking) {
              throw new Error('The workspace agent is working')
            }
          }
        },
        { ref: 'refs/heads/main', oid }
      )
    await expect(switchBranch()).rejects.toThrow('agent is working')
    expect(git(['symbolic-ref', 'HEAD'])).toBe('refs/heads/main')
    agentWorking = false
    await switchBranch()
    expect(git(['symbolic-ref', 'HEAD'])).toBe('refs/heads/topic')
  })
})

it('creates a branch at the same commit while keeping the index and working edits intact', async () => {
  await withCheckout(async (cwd, git) => {
    const oid = git(['rev-parse', 'HEAD'])
    const file = join(cwd, 'file.txt')
    await writeFile(file, 'staged\n')
    git(['add', 'file.txt'])
    await writeFile(file, 'unstaged\n')
    await writeFile(join(cwd, 'new.txt'), 'untracked\n')
    const status = git(['status', '--porcelain'])
    await switchGitScmBranch(cwd, 'new-branch', 'create', {}, { ref: 'refs/heads/main', oid })
    expect(git(['symbolic-ref', '--short', 'HEAD'])).toBe('new-branch')
    expect(git(['rev-parse', 'HEAD'])).toBe(oid)
    expect(git(['status', '--porcelain'])).toBe(status)
    expect(git(['show', ':file.txt'])).toBe('staged')
    expect(await readFile(file, 'utf8')).toBe('unstaged\n')
    expect(await readFile(join(cwd, 'new.txt'), 'utf8')).toBe('untracked\n')
  })
})

it('refuses a header branch switch after the branch changes at the same commit', async () => {
  await withCheckout(async (cwd, git) => {
    const oid = git(['rev-parse', 'HEAD'])
    git(['checkout', '-q', 'topic'])
    await expect(
      switchGitScmBranch(cwd, 'main', 'local', {}, { ref: 'refs/heads/main', oid })
    ).rejects.toThrow('HEAD changed')
    expect(git(['symbolic-ref', '--short', 'HEAD'])).toBe('topic')
    expect(git(['rev-parse', 'HEAD'])).toBe(oid)
  })
})

it.each(['cherry-pick', 'revert'] as const)(
  'refuses to %s after the current branch advances',
  async (action) => {
    await withCheckout(async (cwd, git) => {
      const oid = git(['rev-parse', 'HEAD'])
      await writeFile(join(cwd, 'file.txt'), 'changed\n')
      git(['commit', '-qam', 'advance main'])
      const advanced = git(['rev-parse', 'HEAD'])
      await expect(
        runGitGraphCommitAction(cwd, advanced, action, { ref: 'refs/heads/main', oid })
      ).rejects.toThrow('HEAD changed')
      expect(git(['rev-parse', 'HEAD'])).toBe(advanced)
      expect(git(['status', '--porcelain'])).toBe('')
    })
  }
)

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
    await runGitGraphCommitAction(cwd, base, 'detach', { ref: 'refs/heads/main', oid: base })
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
