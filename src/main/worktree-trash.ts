// Why: releases before worktree removal ran inline renamed checkouts into a sibling trash root and
// deleted them in the background; a quit mid-delete left entries behind. Nothing creates trash now,
// so this sweep only drains those legacy entries.

import type { Stats } from 'node:fs'
import { lstat, readdir, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { removeHostTree } from './host-tree-removal'
import { isFolderRepo } from '../shared/repo-kind'
import { computeWorkspaceRoot, getWorktreePathSettings } from './ipc/worktree-logic'
import type { GlobalSettings } from '../shared/global-settings-types'
import type { Repo } from '../shared/repo-types'
import { parseWslPath } from './wsl'
import { getRepoRoutingConnectionId } from '../shared/execution-host'
import { getPathOps } from './worktree-removal-home-guard'

export const WORKTREE_TRASH_DIR_NAME = '.quirky-worktree-trash'

// `<epoch-ms>-<nonce>`: the only names the retired rename ever generated.
const TRASH_ENTRY_PATTERN = /^wt-\d+-[0-9a-f]{8}$/

export type SweepWorktreeTrashOptions = {
  signal?: AbortSignal
}

function identityOf(stats: Stats): string {
  return `${stats.dev}:${stats.ino}`
}

async function readRealDirectory(path: string): Promise<Stats | null> {
  try {
    const stats = await lstat(path)
    return stats.isDirectory() && !stats.isSymbolicLink() ? stats : null
  } catch {
    return null
  }
}

/**
 * Delete legacy trash entries. Only entries matching the generated name pattern directly inside
 * `<root>/.quirky-worktree-trash` are removed, and only while the root, the trash folder and the
 * entry are real directories whose identity has not changed since they were first read.
 */
export async function sweepStaleWorktreeTrash(
  workspaceRoots: readonly string[],
  options: SweepWorktreeTrashOptions = {}
): Promise<{ removed: number }> {
  const { signal } = options
  let removed = 0
  for (const workspaceRoot of new Set(workspaceRoots)) {
    if (signal?.aborted) {
      break
    }
    const trashRoot = join(workspaceRoot, WORKTREE_TRASH_DIR_NAME)
    const rootStats = await readRealDirectory(workspaceRoot)
    const trashStats = rootStats ? await readRealDirectory(trashRoot) : null
    if (!rootStats || !trashStats) {
      continue
    }
    const isUnchanged = async (): Promise<boolean> => {
      const [rootNow, trashNow] = await Promise.all([
        readRealDirectory(workspaceRoot),
        readRealDirectory(trashRoot)
      ])
      return (
        !!rootNow &&
        !!trashNow &&
        identityOf(rootNow) === identityOf(rootStats) &&
        identityOf(trashNow) === identityOf(trashStats)
      )
    }
    let entries: string[]
    try {
      entries = await readdir(trashRoot)
    } catch {
      continue
    }
    let removedHere = 0
    for (const entry of entries) {
      if (signal?.aborted) {
        break
      }
      if (!TRASH_ENTRY_PATTERN.test(entry)) {
        continue
      }
      const entryPath = join(trashRoot, entry)
      try {
        if (!(await readRealDirectory(entryPath)) || !(await isUnchanged())) {
          continue
        }
        await removeHostTree(entryPath)
        removed += 1
        removedHere += 1
      } catch (error) {
        console.warn(`[worktrees] Failed to sweep leftover worktree at ${entryPath}`, error)
      }
    }
    // nothing refills the root, so drop it once empty; rmdir keeps anything still inside
    if (!signal?.aborted && removedHere === entries.length && (await isUnchanged())) {
      await rmdir(trashRoot).catch(() => {})
    }
  }
  if (removed > 0) {
    console.log(`[worktrees] Swept ${removed} leftover worktree director(ies) from a previous run`)
  }
  return { removed }
}

/**
 * Workspace roots of local git repos, plus each nested repo container when the repo nests its
 * worktrees: the only places the retired rename created trash. A flat layout puts worktrees
 * directly under the root, so a worktree folder is never searched.
 */
export async function collectWorktreeTrashSweepRoots(
  repos: readonly Repo[],
  settings: Pick<GlobalSettings, 'workspaceDir' | 'nestWorkspaces'>,
  options: SweepWorktreeTrashOptions = {}
): Promise<string[]> {
  const roots = new Set<string>()
  for (const repo of repos) {
    if (options.signal?.aborted) {
      break
    }
    if (getRepoRoutingConnectionId(repo) || isFolderRepo(repo) || parseWslPath(repo.path)) {
      continue
    }
    try {
      const pathSettings = getWorktreePathSettings(repo, settings)
      const workspaceRoot = computeWorkspaceRoot(repo.path, pathSettings)
      if (parseWslPath(workspaceRoot)) {
        continue
      }
      roots.add(workspaceRoot)
      if (!pathSettings.nestWorkspaces) {
        continue
      }
      const pathOps = getPathOps(repo.path)
      const repoName = pathOps.basename(repo.path).replace(/\.git$/, '')
      if (repoName && repoName !== '.' && repoName !== '..') {
        const repoRoot = pathOps.join(workspaceRoot, repoName)
        if (await readRealDirectory(repoRoot)) {
          roots.add(repoRoot)
        }
      }
    } catch {
      // A repo with an unusable configured base path simply has no trash root to sweep.
    }
  }
  return [...roots]
}
