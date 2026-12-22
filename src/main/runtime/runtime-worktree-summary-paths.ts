import type { RuntimeWorktreePsSummary } from '../../shared/runtime-types'
import { worktreePathComparisonKey } from '../worktree-path-comparison-key'
import { parseRuntimeWorktreeId } from './runtime-worktree-path-identity'

type ResolvedWorktreePath = { id: string; repoId: string; path: string }
type RuntimeWorktreeSummaryPathCandidate = { summary: RuntimeWorktreePsSummary; order: number }

export type RuntimeWorktreeSummaryPathIndex = {
  platformByRepoId: ReadonlyMap<string, NodeJS.Platform>
  posixAbsolute: Map<string, RuntimeWorktreeSummaryPathCandidate>
  posixRelative: Map<string, RuntimeWorktreeSummaryPathCandidate>
}

export function buildRuntimeWorktreeSummaryPathIndex(
  summaries: ReadonlyMap<string, RuntimeWorktreePsSummary>,
  resolvedWorktrees: readonly ResolvedWorktreePath[],
  platformByRepoId: ReadonlyMap<string, NodeJS.Platform>
): RuntimeWorktreeSummaryPathIndex {
  const index: RuntimeWorktreeSummaryPathIndex = {
    platformByRepoId,
    posixAbsolute: new Map(),
    posixRelative: new Map()
  }
  for (const [order, worktree] of resolvedWorktrees.entries()) {
    const summary = summaries.get(worktree.id)
    if (!summary) {
      continue
    }
    const platform = platformByRepoId.get(worktree.repoId) ?? process.platform
    const candidate = { summary, order }
    if (isPosixAbsoluteRuntimeWorktreePath(worktree.path)) {
      setFirstRuntimeWorktreePathCandidate(
        index.posixAbsolute,
        runtimeWorktreeSummaryPathKey(worktree.repoId, worktree.path, platform),
        candidate
      )
      continue
    }
    setFirstRuntimeWorktreePathCandidate(
      index.posixRelative,
      runtimeWorktreeSummaryPathKey(worktree.repoId, worktree.path, platform),
      candidate
    )
  }
  return index
}

export type RuntimeWorktreePsSummaryLookup = (worktreeId: string) => RuntimeWorktreePsSummary | null

export function createRuntimeWorktreePsSummaryLookup(
  summaries: ReadonlyMap<string, RuntimeWorktreePsSummary>,
  pathIndex: RuntimeWorktreeSummaryPathIndex
): RuntimeWorktreePsSummaryLookup {
  const missingIds = new Set<string>()
  return (worktreeId) => {
    const exact = summaries.get(worktreeId)
    if (exact) {
      return exact
    }
    if (missingIds.has(worktreeId)) {
      return null
    }
    const parsed = parseRuntimeWorktreeId(worktreeId)
    if (!parsed) {
      return null
    }
    const platform = pathIndex.platformByRepoId.get(parsed.repoId) ?? process.platform
    const indexed = findRuntimeWorktreeSummaryByPath(
      pathIndex,
      parsed.repoId,
      parsed.worktreePath,
      platform
    )
    if (indexed) {
      return indexed
    }
    missingIds.add(worktreeId)
    return null
  }
}

export function findRuntimeWorktreeSummaryByPath(
  index: RuntimeWorktreeSummaryPathIndex,
  repoId: string,
  worktreePath: string,
  platform: NodeJS.Platform
): RuntimeWorktreePsSummary | null {
  const candidates = isPosixAbsoluteRuntimeWorktreePath(worktreePath)
    ? index.posixAbsolute
    : index.posixRelative
  return (
    candidates.get(runtimeWorktreeSummaryPathKey(repoId, worktreePath, platform))?.summary ?? null
  )
}

function setFirstRuntimeWorktreePathCandidate(
  candidates: Map<string, RuntimeWorktreeSummaryPathCandidate>,
  key: string,
  candidate: RuntimeWorktreeSummaryPathCandidate
): void {
  if (!candidates.has(key)) {
    candidates.set(key, candidate)
  }
}

function isPosixAbsoluteRuntimeWorktreePath(worktreePath: string): boolean {
  return worktreePath.startsWith('/') && !worktreePath.startsWith('//')
}

function runtimeWorktreeSummaryPathKey(
  repoId: string,
  worktreePath: string,
  platform: NodeJS.Platform
): string {
  return `${repoId}\0${worktreePathComparisonKey(worktreePath, platform)}`
}
