import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import { parsePorcelainV1Records } from '../git/porcelain-v1-records'
import { gitExecFileAsync, gitOptionalLocksDisabledEnv } from '../git/runner'
import { digestWorkingFiles } from './working-file-digest'

const MAX_CHANGED_FILES = 2_000
const MAX_CHANGED_BYTES = 200 * 1024 * 1024
const GIT_TIMEOUT_MS = 30_000
const MAX_INDEX_LISTING_BYTES = 128 * 1024 * 1024

export type WorktreeChanges =
  | { status: 'read'; changeDigest: string; changedFiles: number; ignoredFiles: number }
  | { status: 'too_large' | 'unreadable' }

async function isMissing(file: string): Promise<boolean> {
  try {
    await lstat(file)
    return false
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return true
    }
    throw error
  }
}

async function git(root: string, args: string[]): Promise<string> {
  const { stdout } = await gitExecFileAsync(args, {
    cwd: root,
    timeout: GIT_TIMEOUT_MS,
    env: gitOptionalLocksDisabledEnv(),
    maxBuffer: MAX_INDEX_LISTING_BYTES
  })
  return stdout
}

/**
 * Whether the checkout holds work that `git status` doesn't show: a file marked assume-unchanged or
 * skip-worktree, or a submodule's commits or stashes that no remote has.
 */
async function hidesChanges(root: string): Promise<boolean> {
  const listing = await git(root, ['ls-files', '-v', '--stage', '-z'])
  for (const entry of listing.split('\0').filter(Boolean)) {
    const file = join(root, entry.slice(entry.indexOf('\t') + 1))
    if (entry.startsWith('160000 ', 2)) {
      if (await isMissing(join(file, '.git'))) {
        continue
      }
      const unpushed = await git(file, [
        'rev-list',
        '--max-count=1',
        'HEAD',
        '--branches',
        '--glob=refs/stas[h]',
        '--not',
        '--remotes',
        '--tags'
      ])
      if (unpushed || (await hidesChanges(file))) {
        return true
      }
    } else if (/^[a-zS]/.test(entry) && !(await isMissing(file))) {
      return true
    }
  }
  return false
}

/** What removing this worktree would lose: its index and the contents of changed and untracked files. */
export async function readWorktreeChanges(root: string, headOid: string): Promise<WorktreeChanges> {
  try {
    const [status, index, isHiding] = await Promise.all([
      git(root, [
        'status',
        '--porcelain=v1',
        '-z',
        '--no-renames',
        '--untracked-files=all',
        '--ignored=matching',
        '--ignore-submodules=none'
      ]),
      git(root, ['diff-index', '--cached', '--raw', '-z', '--no-renames', 'HEAD']),
      hidesChanges(root)
    ])
    if (isHiding) {
      return { status: 'unreadable' }
    }
    const records = parsePorcelainV1Records(status)
    const changed = records.filter((record) => record.xy !== '!!')
    if (changed.length > MAX_CHANGED_FILES) {
      return { status: 'too_large' }
    }
    const present: string[] = []
    for (const { xy, path } of changed) {
      if (!xy.includes('D') || !(await isMissing(join(root, path)))) {
        present.push(path)
      }
    }
    const files = await digestWorkingFiles(root, present, MAX_CHANGED_BYTES)
    if (files.digest === null) {
      return { status: files.reason }
    }
    return {
      status: 'read',
      changeDigest: createHash('sha256')
        .update(JSON.stringify([headOid, index, changed, files.digest]))
        .digest('hex'),
      changedFiles: changed.length,
      ignoredFiles: records.length - changed.length
    }
  } catch (error) {
    console.warn('[plugin-workspaces] could not read the changes of a worktree', error)
    return { status: 'unreadable' }
  }
}
