// The files an edit task works on: a copy of the workspace taken from one Git tree, so every edit of
// a delegation starts from the same files and none of them touches the workspace.

import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DelegatedProposal } from '../../../shared/delegation/delegated-task'
import { exportTree, patchBetweenTrees } from '../../fork-loops/loop-checkpoint-tree'
import { gitExecFileAsync } from '../../git/runner'
import { listTreeChanges, snapshotWorkspaceTree } from '../../git/turn-tree-snapshot'
import {
  buildCheckpointEnv,
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit
} from '../checkpoints/git-checkpoint-env'

const CAPTURE_TIMEOUT_MS = 120_000
const DIFF_MAX_BUFFER = 64 * 1024 * 1024
const RAW_CHANGE = /^:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) /
/** As long as Git keeps the objects of a proposal that nothing refers to. */
const PATCH_KEPT_MS = 14 * 86_400_000

/** The workspace as it is now, uncommitted work included. */
export async function workspaceTree(workspace: string): Promise<{ tree: string; head?: string }> {
  const snapshot = await snapshotWorkspaceTree(workspace, { seedIndex: true })
  if ('notGit' in snapshot) {
    throw new Error('The workspace is not the top folder of a Git checkout.')
  }
  if ('failed' in snapshot) {
    throw new Error(`Git couldn’t read the workspace: ${snapshot.failed}`)
  }
  return snapshot
}

/** Writes `tree` into a new folder of its own and answers where. */
export async function copyTree(workspace: string, tree: string, folder: string): Promise<string> {
  const copy = join(folder, 'files')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  await exportTree(workspace, tree, copy)
  return copy
}

export async function changedPaths(workspace: string, from: string, to: string): Promise<string[]> {
  const changes = await listTreeChanges(workspace, from, to)
  return changes.flatMap(({ path, oldPath }) => (oldPath ? [oldPath, path] : [path])).toSorted()
}

/** What `to` holds in each file that differs from `from`. */
export async function changedContents(
  workspace: string,
  from: string,
  to: string
): Promise<Map<string, string>> {
  const { stdout } = await gitExecFileAsync(['diff-tree', '-r', '-z', '--no-renames', from, to], {
    cwd: workspace,
    maxBuffer: DIFF_MAX_BUFFER
  })
  const fields = stdout.split('\0')
  return new Map(
    fields.flatMap((field, at): [string, string][] => {
      const [, mode, blob] = RAW_CHANGE.exec(field) ?? []
      const path = fields[at + 1]
      return at % 2 === 0 && mode && blob && path ? [[path, `${mode} ${blob}`]] : []
    })
  )
}

/** What an edit task changed in its copy. Files Git ignores are left out, as in a commit. */
export async function takeProposal(
  workspace: string,
  { base, copy, patchFile }: { base: string; copy: string; patchFile: string }
): Promise<DelegatedProposal> {
  const index = `${copy}.${randomUUID()}.index`
  const target = { cwd: workspace, timeoutMs: CAPTURE_TIMEOUT_MS }
  const env = buildCheckpointEnv({ GIT_INDEX_FILE: index })
  const git = async (...args: string[]): Promise<string> =>
    (await runCheckpointGit(target, [...CHECKPOINT_INDEX_CONFIG, ...args], { env })).stdout.trim()
  try {
    await git('read-tree', base)
    await git(`--work-tree=${copy}`, 'add', '--all', '--', ':/')
    const tree = await git('write-tree')
    const files = await changedPaths(workspace, base, tree)
    if (files.length === 0) {
      return { base, tree, files, patch: null }
    }
    await writeFile(patchFile, await patchBetweenTrees(workspace, base, tree, files), {
      mode: 0o600
    })
    return { base, tree, files, patch: patchFile }
  } finally {
    await rm(index, { force: true })
  }
}

/** Removes the copies a stopped Quirky left, and patches nobody took in weeks. `kept` names the
 *  delegations somebody still waits for, `running` those at work now. */
export async function removeLeftoverCopies(
  folder: string,
  { kept, running, now }: { kept: ReadonlySet<string>; running: ReadonlySet<string>; now: number }
): Promise<void> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  for (const { name } of entries.filter(
    (entry) => entry.isDirectory() && !running.has(entry.name)
  )) {
    const delegation = join(folder, name)
    const { mtimeMs } = await stat(delegation)
    if (!kept.has(name) && now - mtimeMs > PATCH_KEPT_MS) {
      await rm(delegation, { recursive: true, force: true })
      continue
    }
    for (const task of await readdir(delegation, { withFileTypes: true })) {
      if (task.isDirectory()) {
        await rm(join(delegation, task.name), { recursive: true, force: true })
      }
    }
  }
}
