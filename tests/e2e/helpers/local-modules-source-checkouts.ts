import { runProcess } from '@quirky/process-host'
import { expect } from './quirky-app'

export async function git(args: string[], cwd = process.cwd()): Promise<string> {
  const result = await runProcess({ program: 'git', args, cwd, timeoutMs: 90_000 })
  expect(result.code, `git ${args.join(' ')}: ${result.stderr}`).toBe(0)
  return result.stdout.trim()
}

/**
 * Adds a full detached worktree at every path, concurrently because each one writes the whole
 * repository. Every add settles before a failure is thrown, so `created` names all that need removal.
 */
export async function addSourceCheckouts(
  paths: string[],
  sourceSha: string,
  created: string[]
): Promise<void> {
  const results = await Promise.allSettled(
    paths.map(async (path) => {
      await git(['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--detach', path, sourceSha])
      created.push(path)
    })
  )
  const errors = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []))
  if (errors.length > 0) {
    throw new AggregateError(errors, 'Could not create the source checkouts')
  }
}

/** Removes every checkout concurrently and returns the failures instead of stopping at the first. */
export async function removeSourceCheckouts(created: string[]): Promise<unknown[]> {
  const results = await Promise.allSettled(
    created.map((path) => git(['worktree', 'remove', '--force', path]))
  )
  return results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []))
}
