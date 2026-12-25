import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import type { PluginRecoveryHost } from './plugin-recovery-host'

const CHECKOUT = 'service-repo::/work/spike'

async function git(cwd: string, ...args: string[]): Promise<void> {
  const identity = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid']
  const { code, stderr } = await runProcess({
    program: 'git',
    args: [...identity, '-c', 'commit.gpgsign=false', ...args],
    cwd,
    env: process.env,
    timeoutMs: 30_000
  })
  if (code !== 0) {
    throw new Error(stderr)
  }
}

/** A second checkout of the Git project, a real repository whose one file has uncommitted changes. */
export async function addCheckout(
  host: PluginRecoveryHost,
  { path, committed, working }: { path: string; committed: string; working: string }
) {
  const root = join(host.profile, 'worktrees', 'spike')
  const file = join(root, path)
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, committed)
  await git(root, 'init', '-q', '-b', 'main')
  await git(root, 'add', '.')
  await git(root, 'commit', '-q', '-m', 'Fixture')
  await writeFile(file, working)
  const { worktrees } = host.catalog
  worktrees.push({ id: CHECKOUT, repoId: 'service-repo', projectId: 'service' })
  return {
    workspaceKey: `worktree:${CHECKOUT}`,
    overwrite: (text: string) => writeFile(file, text),
    remove: async () => {
      const at = worktrees.findIndex(({ id }) => id === CHECKOUT)
      worktrees.splice(at, 1)
      await rm(root, { recursive: true })
    }
  }
}
