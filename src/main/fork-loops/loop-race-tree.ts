import { randomUUID } from 'node:crypto'
import { readlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { DiffStats } from '../../shared/fork-loops/loop-types'
import { resolveRealPathSync } from '../../shared/real-path-sync'
import { readRepoIgnoreCase } from '../native-chat/checkpoints/git-checkpoint-commit-attributes-io'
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
const LINK_MODE = '120000 '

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

async function pathsOfMode(root: string, tree: string, mode: string): Promise<string[]> {
  const listed = await git(
    root,
    ['ls-tree', '-r', '-z', '--full-tree', tree],
    {},
    MAX_LISTING_BYTES
  )
  return listed
    .split('\0')
    .filter((entry) => entry.startsWith(mode))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1))
}

/** Where a path is, without following the path itself when it is a link. */
function placeOf(path: string): string {
  const folder = dirname(path)
  return join(resolveRealPathSync(folder) ?? folder, basename(path))
}

/**
 * Paths in the `tree` of the linked worktree `root` where Quirky put a link to the same path of the
 * primary checkout. Git shows such a link when its ignore rule names only folders.
 */
export async function sharedLinksIn(root: string, tree: string): Promise<string[]> {
  const common = await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const primary = dirname(common)
  if (placeOf(join(primary, '.git')) === placeOf(join(root, '.git'))) {
    return []
  }
  const shared: string[] = []
  for (const path of await pathsOfMode(root, tree, LINK_MODE)) {
    const link = join(root, path)
    const target = await readlink(link).catch(() => null)
    if (
      target !== null &&
      placeOf(resolve(dirname(link), target)) === placeOf(join(primary, path))
    ) {
      shared.push(path)
    }
  }
  return shared
}

/**
 * `tree` without the loop's notes, which are no part of any result, and without links into the
 * primary checkout, through which every copy would write into one folder.
 */
export async function treeWithoutQuirkyFiles(root: string, tree: string): Promise<string> {
  const notes = await git(root, ['ls-tree', '--full-tree', tree, '--', LOOP_FILES_DIRECTORY])
  const left = [
    ...(notes === '' ? [] : [LOOP_FILES_DIRECTORY]),
    ...(await sharedLinksIn(root, tree))
  ]
  if (left.length === 0) {
    return tree
  }
  const index = join(tmpdir(), `quirky-race-${randomUUID()}.index`)
  const env = { GIT_INDEX_FILE: index, GIT_LITERAL_PATHSPECS: '1' }
  try {
    await git(root, ['read-tree', tree], env)
    await git(root, ['rm', '-r', '-q', '-f', '--cached', '--', ...left], env)
    return await git(root, ['write-tree'], env)
  } finally {
    await rm(index, { force: true })
  }
}

/**
 * Folders of `tree` that are git repositories of their own. The tree holds only a link to the commit
 * of each, so nothing in them is ever saved or copied.
 */
export function repositoriesIn(root: string, tree: string): Promise<string[]> {
  return pathsOfMode(root, tree, REPOSITORY_MODE)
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
  return snapshot && raceContents(await treeWithoutQuirkyFiles(root, snapshot.treeId), outputs)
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
  const isCaseBlind = await readRepoIgnoreCase({
    cwd: workspace.workspacePath,
    timeoutMs: GIT_TIMEOUT_MS
  })
  const isRecased = (path: string): boolean =>
    isCaseBlind &&
    inTree.some((other) => other !== path && other.toLowerCase() === path.toLowerCase())
  for (const path of inTree) {
    if (isRecased(path)) {
      unwritable.push(`${path}: only the case of its name changed`)
      continue
    }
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
