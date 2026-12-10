import { createHash } from 'node:crypto'
import type {
  RuntimeWorktreePsConditionalResult,
  RuntimeWorktreePsResult
} from '../../../shared/runtime-types'

// Snapshot IDs use 192 SHA-256 bits for content identity, not authentication.
const SNAPSHOT_ID_LENGTH = 32
// Keep enough bases for independent Home and host-screen pollers.
const RECENT_SNAPSHOT_LIMIT = 16

// Row hashes only, never row content: eviction costs one full reply, never correctness.
const recentRowHashes = new Map<string, readonly string[]>()

function digest(value: string): string {
  return createHash('sha256').update(value).digest('base64url').slice(0, SNAPSHOT_ID_LENGTH)
}

function identify(result: RuntimeWorktreePsResult): {
  snapshotId: string
  rowHashes: string[]
} {
  const rowHashes = result.worktrees.map((row) => digest(JSON.stringify(row)))
  const snapshotId = digest(JSON.stringify({ ...result, worktrees: rowHashes }))
  return { snapshotId, rowHashes }
}

function remember(snapshotId: string, rowHashes: readonly string[]): void {
  // Delete before set so the entry moves to the newest LRU position.
  recentRowHashes.delete(snapshotId)
  recentRowHashes.set(snapshotId, rowHashes)
  if (recentRowHashes.size > RECENT_SNAPSHOT_LIMIT) {
    const oldest = recentRowHashes.keys().next().value
    if (oldest !== undefined) {
      recentRowHashes.delete(oldest)
    }
  }
}

function rowsFromBase(
  result: RuntimeWorktreePsResult,
  rowHashes: readonly string[],
  baseRowHashes: readonly string[]
): (number | RuntimeWorktreePsResult['worktrees'][number])[] {
  const baseIndexByHash = new Map<string, number>()
  baseRowHashes.forEach((hash, index) => {
    if (!baseIndexByHash.has(hash)) {
      baseIndexByHash.set(hash, index)
    }
  })
  return result.worktrees.map((row, index) => baseIndexByHash.get(rowHashes[index]!) ?? row)
}

// Content identity does not depend on clients or cache lifetime.
export function resolveWorktreeCatalogSnapshot(
  result: RuntimeWorktreePsResult,
  afterSnapshotId: string | null,
  options?: { acceptRowDelta?: boolean }
): RuntimeWorktreePsConditionalResult {
  const { snapshotId, rowHashes } = identify(result)
  const baseRowHashes =
    options?.acceptRowDelta === true && afterSnapshotId !== null
      ? recentRowHashes.get(afterSnapshotId)
      : undefined
  remember(snapshotId, rowHashes)
  if (afterSnapshotId === snapshotId) {
    return { unchanged: true, snapshotId }
  }
  if (afterSnapshotId !== null && baseRowHashes) {
    const { worktrees: _worktrees, ...envelope } = result
    return {
      ...envelope,
      snapshotId,
      baseSnapshotId: afterSnapshotId,
      rowsFromBase: rowsFromBase(result, rowHashes, baseRowHashes)
    }
  }
  return { ...result, snapshotId }
}
