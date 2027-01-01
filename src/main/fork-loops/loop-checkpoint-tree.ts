import { randomUUID } from 'node:crypto'
import { mkdir, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  buildCheckpointEnv,
  CHECKPOINT_IDENTITY_ENV,
  runCheckpointGit
} from '../native-chat/checkpoints/git-checkpoint-env'
import { deleteGitCheckpointRefs } from '../native-chat/checkpoints/git-checkpoint-restore'
import { readTreeVersion } from '../native-chat/turn-review/revert/turn-tree-version'
import { sha256Of } from './loop-artifact-store'
import type { HeldTree } from './loop-checkpoint-store'

const LOOP_CHECKPOINT_REFS_PREFIX = 'refs/quirky/loop-checkpoints'
const GIT_TIMEOUT_MS = 30_000
const FOLDER_MODE = '040000 '
const MAX_DIFF_BYTES = 8 * 1024 * 1024

function refPrefixOf(loopId: string): string {
  return `${LOOP_CHECKPOINT_REFS_PREFIX}/${sha256Of(loopId).slice(0, 24)}/`
}

const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = {}, maxBuffer?: number) =>
  runCheckpointGit({ cwd, timeoutMs: GIT_TIMEOUT_MS }, args, {
    env: buildCheckpointEnv(env),
    ...(maxBuffer ? { maxBuffer } : {})
  })

/** The folder itself when it is the top of its git worktree; tree paths are only its own there. */
export async function gitWorkspaceRoot(workspacePath: string): Promise<string | null> {
  const { stdout } = await git(workspacePath, ['rev-parse', '--show-toplevel'])
  const [top, folder] = await Promise.all([realpath(stdout.trim()), realpath(workspacePath)])
  return top === folder ? folder : null
}

/** Keeps `tree` from being collected, through a ref no branch, index or worktree refers to. */
export function holdTree(cwd: string, loopId: string, tree: string): Promise<HeldTree> {
  return holdTreeUnder(cwd, refPrefixOf(loopId), tree, 'quirky loop checkpoint')
}

/** `refPrefix` names everything one owner holds for one of its loops or chats. */
export async function holdTreeUnder(
  cwd: string,
  refPrefix: string,
  tree: string,
  message: string
): Promise<HeldTree> {
  const ref = `${refPrefix}${tree}`
  const commit = await git(cwd, ['commit-tree', tree, '-m', message], CHECKPOINT_IDENTITY_ENV)
  await git(cwd, ['update-ref', ref, commit.stdout.trim()])
  const common = await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return { id: tree, ref, gitCommonDir: common.stdout.trim() }
}

export async function isTreeHeld({ id, ref, gitCommonDir }: HeldTree): Promise<boolean> {
  try {
    const { stdout } = await git(gitCommonDir, [
      'rev-parse',
      '--verify',
      '--quiet',
      `${ref}^{tree}`
    ])
    return stdout.trim() === id
  } catch {
    return false
  }
}

/** Lets go of every tree held for `loopId` except `kept`, whatever an earlier cleanup left. */
export function releaseTrees(
  gitCommonDir: string,
  loopId: string,
  kept: ReadonlySet<string>
): Promise<void> {
  return releaseTreesUnder(gitCommonDir, refPrefixOf(loopId), kept)
}

export async function releaseTreesUnder(
  gitCommonDir: string,
  refPrefix: string,
  kept: ReadonlySet<string>
): Promise<void> {
  const listed = await git(gitCommonDir, ['for-each-ref', '--format=%(refname)', refPrefix])
  const unkept = listed.stdout.split('\n').filter((ref) => ref !== '' && !kept.has(ref))
  if (unkept.length > 0) {
    await deleteGitCheckpointRefs({ cwd: gitCommonDir, timeoutMs: GIT_TIMEOUT_MS }, unkept, {
      gitCommonDir,
      includeSubmodules: false
    })
  }
}

export type TreeFile =
  | { kind: 'missing' }
  | { kind: 'file'; bytes: Buffer; executable: boolean }
  /** A folder, a link, a submodule or a file over the size limit. */
  | { kind: 'other'; isFolder: boolean }

/** What a checkout of `tree` would write at `path`. */
export async function readTreeFile(root: string, tree: string, path: string): Promise<TreeFile> {
  const version = await readTreeVersion(root, tree, '', path)
  if (version) {
    return { kind: 'file', bytes: version.checkedOut, executable: version.executable }
  }
  const { stdout } = await git(root, ['ls-tree', '-z', '--full-tree', tree, '--', path], {
    GIT_LITERAL_PATHSPECS: '1'
  })
  return stdout === ''
    ? { kind: 'missing' }
    : { kind: 'other', isFolder: stdout.startsWith(FOLDER_MODE) }
}

/** The patch from `before` to `after` for `paths`, read from the trees alone. */
export async function patchBetweenTrees(
  root: string,
  before: string,
  after: string,
  paths: readonly string[]
): Promise<string> {
  if (paths.length === 0) {
    return ''
  }
  const { stdout } = await git(
    root,
    [
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      before,
      after,
      '--',
      ...paths
    ],
    { GIT_LITERAL_PATHSPECS: '1' },
    MAX_DIFF_BYTES
  )
  return stdout
}

/** Writes the whole of `tree` under `directory`, through an index of its own. */
export async function exportTree(root: string, tree: string, directory: string): Promise<void> {
  await mkdir(directory, { recursive: true })
  const index = join(directory, `..`, `.export-${randomUUID()}.index`)
  try {
    await git(root, ['read-tree', tree], { GIT_INDEX_FILE: index })
    await git(root, ['checkout-index', '--all', `--prefix=${directory}/`], {
      GIT_INDEX_FILE: index
    })
  } finally {
    await rm(index, { force: true })
  }
}
