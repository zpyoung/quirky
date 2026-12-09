import { lstat, stat } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import type { Store } from './persistence'
import type { AiVaultSession } from '../shared/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID, normalizeExecutionHostId } from '../shared/execution-host'
import { isPathInsideOrEqual } from '../shared/cross-platform-path'
import { splitWorktreeId } from '../shared/worktree/id'
import { buildKnownQuirkyWorkspaceLayouts } from '../shared/worktree/ownership'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../shared/workspace-cleanup-evaluation'
import { isDefinitiveAbsence } from '../shared/definitive-filesystem-absence'
import {
  invalidateAiVaultSessionListCache,
  listAiVaultSessions
} from './ai-vault/cached-session-list'
import { deleteAiVaultSessionForRemoteClient } from './ai-vault/host-session-delete'
import { readTranscriptLastCwd } from './workspace-cleanup-transcript-last-cwd'

export type ChatHistorySweepResult = { deleted: number; failed: number; freedBytes: number }

/** Agents whose transcripts are one self-contained file per session; Codex rollouts can be forked from and stay. */
const SWEPT_AGENTS: ReadonlySet<AiVaultSession['agent']> = new Set(['claude'])

type GoneFolder = { ancestor: string; name: string; path: string }

/** The deepest existing ancestor of a path and the first missing name below it; null when the path exists or its state is unprovable. */
async function goneFolderOf(path: string): Promise<GoneFolder | null> {
  let current = path
  let name: string | null = null
  for (;;) {
    let present = true
    try {
      await lstat(current)
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return null
      }
      present = false
    }
    if (present) {
      return name === null ? null : { ancestor: current, name, path: resolve(current, name) }
    }
    const parent = dirname(current)
    if (parent === current) {
      return null
    }
    name = basename(current)
    current = parent
  }
}

/** Where Quirky puts workspaces, so a missing folder outside them is never mistaken for a deleted workspace. */
function managedRoots(store: Store): string[] {
  const settings = store.getSettings()
  const roots = new Set<string>()
  for (const layout of buildKnownQuirkyWorkspaceLayouts(settings)) {
    roots.add(resolve(layout.path))
  }
  for (const repo of store.getRepos()) {
    for (const layout of buildKnownQuirkyWorkspaceLayouts(settings, repo)) {
      roots.add(resolve(layout.path))
    }
  }
  return [...roots]
}

/** Every checkout, folder project and workspace (renamed ones' earlier paths included) Quirky still lists. */
function listedPaths(store: Store): string[] {
  const paths = store.getRepos().map((repo) => resolve(repo.path))
  for (const folder of store.getFolderWorkspaces()) {
    paths.push(resolve(folder.folderPath))
  }
  for (const [worktreeId, meta] of Object.entries(store.getAllWorktreeMeta())) {
    for (const id of [worktreeId, ...(meta.priorWorktreeIds ?? [])]) {
      const path = splitWorktreeId(id)?.worktreePath
      if (path) {
        paths.push(resolve(path))
      }
    }
  }
  return paths
}

function isListedUnder(folder: string, listed: readonly string[]): boolean {
  return listed.some(
    (path) => isPathInsideOrEqual(folder, path) || isPathInsideOrEqual(path, folder)
  )
}

async function fileSize(path: string): Promise<number> {
  return stat(path).then(
    (stats) => stats.size,
    () => 0
  )
}

/**
 * Trashes Claude Code transcripts of workspaces that no longer exist: the transcript's folder is
 * absent under a Quirky workspace root, nothing Quirky lists is in it, the transcript has sat idle
 * past the grace period, and it was not resumed from another folder.
 */
export async function deleteChatHistoryOfDeletedWorkspaces(
  store: Store,
  signal: AbortSignal
): Promise<ChatHistorySweepResult> {
  const result: ChatHistorySweepResult = { deleted: 0, failed: 0, freedBytes: 0 }
  const roots = managedRoots(store)
  if (roots.length === 0) {
    return result
  }
  const listed = listedPaths(store)
  const now = Date.now()
  const { sessions } = await listAiVaultSessions({ unlimited: true, scopePaths: roots }, { signal })
  const goneByCwd = new Map<string, Promise<GoneFolder | null>>()
  for (const session of sessions) {
    signal.throwIfAborted()
    if (
      !session.cwd ||
      !SWEPT_AGENTS.has(session.agent) ||
      normalizeExecutionHostId(session.executionHostId) !== LOCAL_EXECUTION_HOST_ID
    ) {
      continue
    }
    const modifiedAt = Date.parse(session.modifiedAt)
    if (!Number.isFinite(modifiedAt) || now - modifiedAt < WORKSPACE_CLEANUP_RULE_GRACE_MS) {
      continue
    }
    const cwd = resolve(session.cwd)
    const root = roots.find((candidate) => isPathInsideOrEqual(candidate, cwd))
    if (!root) {
      continue
    }
    let gonePromise = goneByCwd.get(cwd)
    if (!gonePromise) {
      gonePromise = goneFolderOf(cwd)
      goneByCwd.set(cwd, gonePromise)
    }
    const gone = await gonePromise
    // The folder that vanished must sit inside the root, so an unmounted drive never reads as deleted workspaces.
    if (
      !gone ||
      !isPathInsideOrEqual(root, gone.ancestor) ||
      gone.path === root ||
      isListedUnder(gone.path, listed)
    ) {
      continue
    }
    const lastCwd = await readTranscriptLastCwd(session.filePath)
    if (!lastCwd || !isPathInsideOrEqual(gone.path, resolve(lastCwd))) {
      continue
    }
    const sizeBytes = await fileSize(session.filePath)
    // this host's own remover: Trash on desktop, permanent removal on quirkyd
    const outcome = await deleteAiVaultSessionForRemoteClient({
      agent: session.agent,
      filePath: session.filePath,
      sessionId: session.sessionId
    })
    if (outcome.outcome === 'deleted') {
      result.deleted += 1
      result.freedBytes += sizeBytes
    } else {
      result.failed += 1
    }
  }
  if (result.deleted > 0) {
    invalidateAiVaultSessionListCache()
  }
  return result
}
