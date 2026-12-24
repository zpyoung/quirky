import { runProcess } from '@quirky/process-host'
import assert from 'node:assert/strict'
import type { Stats } from 'node:fs'
import { lstat, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

/**
 * Runs Git against the repository that `cwd` is in, whatever repository the parent process was
 * pointed at. A failure names the command and carries its stderr.
 */
export async function git(args: string[], cwd = process.cwd()): Promise<string> {
  const command = `git ${args.join(' ')} (in ${cwd})`
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_'))
  )
  const result = await runProcess({ program: 'git', args, cwd, env, timeoutMs: 90_000 }).catch(
    (error) => {
      throw new Error(`${command} did not run: ${String(error)}`, { cause: error })
    }
  )
  if (result.code !== 0 || result.timedOut) {
    const exit = result.timedOut ? 'timed out' : `exit ${result.code ?? result.signal}`
    throw new Error(`${command} failed, ${exit}: ${result.stderr.trim()}`)
  }
  return result.stdout.trim()
}

/** Repeats every child failure in the message, so a report that drops `errors` still shows them. */
export function combinedFailure(summary: string, errors: unknown[]): AggregateError {
  return new AggregateError(errors, [summary, ...errors.map(String)].join('\n'))
}

function failures(results: PromiseSettledResult<unknown>[]): unknown[] {
  return results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []))
}

/** Fails unless `path` is still the very directory that `identity` was read from. */
async function assertSameDirectory(path: string, identity: Stats): Promise<void> {
  const current = await lstat(path)
  assert.ok(current.isDirectory(), `${path} is not a real directory`)
  assert.equal(await realpath(path), path, `${path} is reached through a symlink`)
  assert.deepEqual([current.dev, current.ino], [identity.dev, identity.ino], `${path} was replaced`)
}

export type SourceCheckouts = {
  directory: string
  sourceSha: string
  /** Adds a detached worktree at `sourceSha` under `directory` for every name. */
  add(names: readonly string[]): Promise<void>
  /** Returns every checkout to `sourceSha`; changes none unless all of them are still intact. */
  reset(): Promise<void>
  /** Returns the failures, and keeps `directory` when any checkout could not be safely removed. */
  dispose(): Promise<unknown[]>
}

/**
 * A temp directory of detached worktrees of `sourceRepository` at the commit it has now. Reset and
 * removal only touch worktrees added here, and refuse one that no longer proves it is that worktree.
 */
export async function createSourceCheckouts(
  prefix: string,
  sourceRepository = process.cwd()
): Promise<SourceCheckouts> {
  // git prints relative git dirs against the physical cwd, not a symlinked spelling of it
  const sourceRoot = await realpath(sourceRepository)
  const sourceSha = await git(['rev-parse', 'HEAD'], sourceRoot)
  const commonDir = await realpath(
    resolve(sourceRoot, await git(['rev-parse', '--git-common-dir'], sourceRoot))
  )
  const directory = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  const identity = await lstat(directory)
  const created = new Map<string, Stats>()

  /** Returns the worktree's Git directory once it proves it is still the detached one added here. */
  async function verifiedGitDir(path: string, added: Stats): Promise<string> {
    await assertSameDirectory(directory, identity)
    // `git worktree move` can bring a worktree with consistent metadata to this path
    await assertSameDirectory(path, added)
    assert.ok((await lstat(join(path, '.git'))).isFile(), `${path} is not a linked worktree`)
    const [topLevel = '', printedGitDir = '', printedCommonDir = ''] = (
      await git(['rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir'], path)
    ).split('\n')
    const gitDir = await realpath(resolve(path, printedGitDir))
    assert.equal(await realpath(topLevel), path, `${path} is not its own work tree root`)
    assert.equal(
      await realpath(resolve(path, printedCommonDir)),
      commonDir,
      `${path} is linked to another repository`
    )
    assert.equal(
      dirname(gitDir),
      join(commonDir, 'worktrees'),
      `${path} has no worktree metadata in the source repository`
    )
    // A copied .git file passes every check above; only the metadata's back-link names its owner.
    const backLink = (await readFile(join(gitDir, 'gitdir'), 'utf8')).trim()
    assert.equal(
      await realpath(resolve(gitDir, backLink)),
      join(path, '.git'),
      `${path} borrows another worktree's metadata`
    )
    assert.equal(
      await git(['rev-parse', '--abbrev-ref', 'HEAD'], path),
      'HEAD',
      `${path} is not detached`
    )
    return gitDir
  }

  return {
    directory,
    sourceSha,
    async add(names) {
      // Every add settles before a failure is thrown, so `dispose` sees all that need removal.
      const errors: unknown[] = []
      const added: { path: string; addedIdentity: Stats }[] = []
      // one at a time: git reads every worktree's metadata, and fails on one that is half written
      for (const name of names) {
        try {
          assert.ok(name === basename(name) && !/^\.{0,2}$/.test(name), `${name} is not a name`)
          const path = join(directory, name)
          await git(
            [
              '-c',
              'core.hooksPath=/dev/null',
              'worktree',
              'add',
              '--no-checkout',
              '--detach',
              path,
              sourceSha
            ],
            sourceRoot
          )
          const addedIdentity = await lstat(path)
          created.set(path, addedIdentity)
          added.push({ path, addedIdentity })
        } catch (error) {
          errors.push(error)
        }
      }
      // Nothing is populated until every new worktree proves itself; earlier batches stay untouched.
      let proven: { path: string; addedIdentity: Stats; gitDir: string }[] = []
      if (errors.length === 0) {
        const checks = await Promise.allSettled(
          added.map(async ({ path, addedIdentity }) => {
            const gitDir = await verifiedGitDir(path, addedIdentity)
            const entries = (await readdir(path)).sort()
            assert.deepEqual(entries, ['.git'], `${path} is not empty before checkout`)
            return { path, addedIdentity, gitDir }
          })
        )
        errors.push(...failures(checks))
        proven = checks.flatMap((check) => (check.status === 'fulfilled' ? [check.value] : []))
      }
      if (errors.length === 0) {
        const populated = await Promise.allSettled(
          proven.map(async ({ path, addedIdentity, gitDir }) => {
            await assertSameDirectory(directory, identity)
            await assertSameDirectory(path, addedIdentity)
            // Pinned read-tree populates only this verified, empty worktree; it never resets or cleans others.
            await git(
              [
                '-c',
                'core.hooksPath=/dev/null',
                `--git-dir=${gitDir}`,
                `--work-tree=${path}`,
                'read-tree',
                '--reset',
                '-u',
                sourceSha
              ],
              path
            )
          })
        )
        errors.push(...failures(populated))
      }
      if (errors.length > 0) {
        throw combinedFailure('Could not create the source checkouts', errors)
      }
    },
    async reset() {
      const checks = await Promise.allSettled(
        Array.from(created, async ([path, added]) => ({
          path,
          gitDir: await verifiedGitDir(path, added)
        }))
      )
      const refused = failures(checks)
      if (refused.length > 0) {
        throw combinedFailure('Refused to reset the source checkouts', refused)
      }
      const proven = checks.flatMap((check) => (check.status === 'fulfilled' ? [check.value] : []))
      const results = await Promise.allSettled(
        proven.map(async ({ path, gitDir }) => {
          // Pinned, so a .git file rewritten after the check cannot redirect these commands.
          const pinned = [
            '-c',
            'core.hooksPath=/dev/null',
            `--git-dir=${gitDir}`,
            `--work-tree=${path}`
          ]
          await git([...pinned, 'reset', '--hard', '--quiet', sourceSha], path)
          await git([...pinned, 'clean', '-ffdxq'], path)
          assert.equal(
            await git([...pinned, 'status', '--porcelain', '--ignored'], path),
            '',
            `${path} is clean`
          )
        })
      )
      const errors = failures(results)
      if (errors.length > 0) {
        throw combinedFailure('Could not reset the source checkouts', errors)
      }
    },
    async dispose() {
      const errors = failures(
        await Promise.allSettled(
          Array.from(created, async ([path, added]) => {
            // `worktree remove` follows a symlink to whichever worktree it names.
            await verifiedGitDir(path, added)
            await git(['worktree', 'remove', '--force', path], sourceRoot)
          })
        )
      )
      if (errors.length > 0) {
        return [...errors, new Error(`Kept ${directory} for inspection`)]
      }
      try {
        await assertSameDirectory(directory, identity)
        await rm(directory, { recursive: true, force: true })
      } catch (error) {
        return [error]
      }
      return []
    }
  }
}
