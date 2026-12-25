import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DiffStats } from '../../shared/fork-loops/loop-types'
import {
  buildCheckpointEnv,
  CHECKPOINT_IDENTITY_ENV,
  runCheckpointGit
} from '../native-chat/checkpoints/git-checkpoint-env'
import { readTreeFile, type TreeFile } from './loop-checkpoint-tree'
import type { LoopEvidenceTools } from './loop-driver-types'
import { isLoopFile, LOOP_FILES_DIRECTORY } from './loop-iteration-evidence'
import type { LoopWorkspaceTarget } from './loop-notes-file'
import { manifestDigest, readOutputs, type OutputManifest } from './loop-output-files'
import type { RaceContents } from './loop-race-records'

const GIT_TIMEOUT_MS = 30_000
const MAX_LISTING_BYTES = 64 * 1024 * 1024
const REPOSITORY_MODE = '160000 '

async function git(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv = {},
  maxBuffer?: number
): Promise<string> {
  const { stdout } = await runCheckpointGit({ cwd, timeoutMs: GIT_TIMEOUT_MS }, args, {
    env: buildCheckpointEnv(env),
    ...(maxBuffer ? { maxBuffer } : {})
  })
  return stdout.trim()
}

/** `tree` without the loop's notes, which are its own scratch and no part of any result. */
export async function treeWithoutLoopFiles(root: string, tree: string): Promise<string> {
  const listed = await git(root, ['ls-tree', '--full-tree', tree, '--', LOOP_FILES_DIRECTORY])
  if (listed === '') {
    return tree
  }
  const index = join(tmpdir(), `quirky-race-${randomUUID()}.index`)
  const env = { GIT_INDEX_FILE: index }
  try {
    await git(root, ['read-tree', tree], env)
    await git(root, ['rm', '-r', '-q', '-f', '--cached', '--', LOOP_FILES_DIRECTORY], env)
    return await git(root, ['write-tree'], env)
  } finally {
    await rm(index, { force: true })
  }
}

/**
 * Folders of `tree` that are git repositories of their own. The tree holds only a link to the commit
 * of each, so nothing in them is ever saved or copied.
 */
export async function repositoriesIn(root: string, tree: string): Promise<string[]> {
  const listed = await git(
    root,
    ['ls-tree', '-r', '-z', '--full-tree', tree],
    {},
    MAX_LISTING_BYTES
  )
  return listed
    .split('\0')
    .filter((entry) => entry.startsWith(REPOSITORY_MODE))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1))
}

/** Commits `tree` on top of `parent` without moving any branch, for a worktree to start from. */
export function commitOf(root: string, tree: string, parent: string): Promise<string> {
  return git(
    root,
    ['commit-tree', tree, '-p', parent, '-m', 'quirky race start'],
    CHECKPOINT_IDENTITY_ENV
  )
}

export async function isAncestor(root: string, ancestor: string): Promise<boolean> {
  const { exitCode } = await runCheckpointGit(
    { cwd: root, timeoutMs: GIT_TIMEOUT_MS },
    ['merge-base', '--is-ancestor', ancestor, 'HEAD'],
    { env: buildCheckpointEnv(), allowNonZeroExit: true }
  )
  return exitCode === 0
}

/** Where every branch points. */
export async function branchesOf(root: string): Promise<Map<string, string>> {
  const listed = await git(root, [
    'for-each-ref',
    '--format=%(refname:short) %(objectname)',
    'refs/heads'
  ])
  return new Map(
    listed.split('\n').flatMap((line): [string, string][] => {
      const [name, commit] = line.split(' ')
      return name && commit ? [[name, commit]] : []
    })
  )
}

export function raceContents(tree: string, outputs: OutputManifest | null): RaceContents {
  return { tree, outputs: outputs && manifestDigest(outputs) }
}

/** What a workspace holds now; null when git can't read it. */
export async function contentsNow(
  workspace: LoopWorkspaceTarget,
  tools: Pick<LoopEvidenceTools, 'snapshotTree'>,
  roots: readonly string[]
): Promise<RaceContents | null> {
  const root = workspace.workspacePath
  const snapshot = await tools.snapshotTree(workspace)
  const outputs = roots.length > 0 ? await readOutputs(root, roots) : null
  return snapshot && raceContents(await treeWithoutLoopFiles(root, snapshot.treeId), outputs)
}

/** The same text for the same files and named outputs. */
export function contentsKey({ tree, outputs }: RaceContents): string {
  return JSON.stringify([tree, outputs])
}

function changedOutputPaths(from: OutputManifest | null, to: OutputManifest | null): string[] {
  const before = new Map((from?.files ?? []).map(({ path, sha256 }) => [path, sha256]))
  const after = new Map((to?.files ?? []).map(({ path, sha256 }) => [path, sha256]))
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (path) => before.get(path) !== after.get(path)
  )
}

const isFolder = (file: TreeFile): boolean => file.kind === 'other' && file.isFolder

/**
 * What a worker changed since the race's start, and why the restore could not write some of it: a
 * result that can't be applied must not win. Null when git couldn't say what changed.
 */
export async function changesSinceStart(
  workspace: LoopWorkspaceTarget,
  tools: Pick<LoopEvidenceTools, 'diffTrees'>,
  from: { tree: string; outputs: OutputManifest | null },
  to: { tree: string; outputs: OutputManifest | null }
): Promise<{ diff: DiffStats; unwritable: string[] } | null> {
  const stats = await tools.diffTrees(
    { treeId: from.tree, headSha: null },
    { treeId: to.tree, headSha: null },
    workspace
  )
  if (!stats) {
    return null
  }
  const inTree = stats.files.filter((path) => !isLoopFile(path))
  const unwritable: string[] = []
  for (const path of inTree) {
    const before = await readTreeFile(workspace.workspacePath, from.tree, path)
    const after = await readTreeFile(workspace.workspacePath, to.tree, path)
    if (isFolder(before) || isFolder(after)) {
      unwritable.push(`${path}: a folder and a file took each other's place`)
    } else if (before.kind === 'other' || after.kind === 'other') {
      unwritable.push(`${path}: a link, a submodule or a file over 5 MB`)
    } else if (
      before.kind === 'file' &&
      after.kind === 'file' &&
      before.executable !== after.executable
    ) {
      unwritable.push(`${path}: its executable bit changed`)
    }
  }
  const files = [...new Set([...inTree, ...changedOutputPaths(from.outputs, to.outputs)])]
  return { diff: { ...stats, files }, unwritable }
}
