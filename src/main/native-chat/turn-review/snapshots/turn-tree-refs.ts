import { createHash } from 'node:crypto'
import {
  buildCheckpointEnv,
  CHECKPOINT_IDENTITY_ENV,
  runCheckpointGit
} from '../../checkpoints/git-checkpoint-env'
import { deleteGitCheckpointRefs } from '../../checkpoints/git-checkpoint-restore'

export const TURN_TREE_REFS_PREFIX = 'refs/quirky/turn-trees'
const GIT_TIMEOUT_MS = 15_000

const hash = (value: string, length: number): string =>
  createHash('sha256').update(value).digest('hex').slice(0, length)

/** Every ref of one chat's turns sits under this, and no other chat's does. */
export function turnTreeScopeRefPrefix(sessionId: string): string {
  return `${TURN_TREE_REFS_PREFIX}/${hash(sessionId, 24)}/`
}

export function turnTreeRef(sessionId: string, turnId: string): string {
  return `${turnTreeScopeRefPrefix(sessionId)}turn-${hash(turnId, 20)}`
}

/** One ref that keeps both of a turn's trees reachable, through a commit whose tree holds them. */
export async function holdTurnTrees(
  cwd: string,
  ref: string,
  fromTree: string,
  toTree: string
): Promise<void> {
  const target = { cwd, timeoutMs: GIT_TIMEOUT_MS }
  const env = buildCheckpointEnv(CHECKPOINT_IDENTITY_ENV)
  const both = await runCheckpointGit(target, ['mktree'], {
    env,
    stdin: `040000 tree ${fromTree}\tfrom\n040000 tree ${toTree}\tto\n`
  })
  const commit = await runCheckpointGit(target, ['commit-tree', both.stdout.trim()], {
    env,
    stdin: 'quirky turn snapshots\n'
  })
  await runCheckpointGit(target, ['update-ref', ref, commit.stdout.trim()])
}

export async function hasTurnTreeRef(gitCommonDir: string, ref: string): Promise<boolean> {
  const result = await runCheckpointGit(
    { cwd: gitCommonDir, timeoutMs: GIT_TIMEOUT_MS },
    ['rev-parse', '--verify', '--quiet', `${ref}^{tree}`],
    { allowNonZeroExit: true }
  )
  return result.exitCode === 0
}

/** Deletes `refs`, and with `sweepScopePrefix` everything under it. Run on the shared git directory,
 *  so it works after the worktree the refs were written from is gone. Throws when git refuses. */
export async function deleteTurnTreeRefs(
  gitCommonDir: string,
  refs: readonly string[],
  sweepScopePrefix?: string
): Promise<void> {
  const outside = [...refs, ...(sweepScopePrefix ? [sweepScopePrefix] : [])].find(
    (ref) => !ref.startsWith(`${TURN_TREE_REFS_PREFIX}/`)
  )
  if (outside !== undefined) {
    throw new Error(`refusing to delete a ref outside the turn snapshots: ${outside}`)
  }
  await deleteGitCheckpointRefs({ cwd: gitCommonDir, timeoutMs: GIT_TIMEOUT_MS }, refs, {
    gitCommonDir,
    includeSubmodules: false,
    ...(sweepScopePrefix ? { sweepScopePrefix } : {})
  })
}
