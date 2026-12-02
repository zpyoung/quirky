import type { ExecutionHostId } from '../../shared/execution-host'
import { canonicalWorktreeIdentity } from '../../shared/worktree/identity'
import {
  WORKTREE_PORT_BLOCK_SIZE,
  readPortBlock,
  type WorktreePortBlock
} from '../../shared/worktree/port-block-types'

export const WORKTREE_PORT_RANGE_START = 41000
export const WORKTREE_PORT_RANGE_END = 48999
export const PORT_BLOCK_ENV_KEYS = ['PORT', 'QUIRKY_PORT', 'CONDUCTOR_PORT'] as const

/** The persisted block map and the signal that it changed; the owner decides how it is saved. */
export type WorktreePortBlockStorage = {
  blocks: () => Record<string, WorktreePortBlock>
  changed: () => void
}

/** Persisted rows are untrusted, so only blocks on a slot boundary inside the range count; slots never overlap. */
function readAllocatedBlock(value: unknown): WorktreePortBlock | undefined {
  const block = readPortBlock(value)
  return block &&
    block.start >= WORKTREE_PORT_RANGE_START &&
    block.start + block.size - 1 <= WORKTREE_PORT_RANGE_END &&
    (block.start - WORKTREE_PORT_RANGE_START) % WORKTREE_PORT_BLOCK_SIZE === 0
    ? block
    : undefined
}

/**
 * Reserves aligned blocks of ports per workspace key on this host. A block is never handed to two
 * keys, and stays reserved until `release`, so callers release only after a confirmed removal.
 */
export class WorktreePortBlocks {
  constructor(private readonly storage: WorktreePortBlockStorage) {}

  get(key: string): WorktreePortBlock | null {
    return readAllocatedBlock(this.storage.blocks()[key]) ?? null
  }

  /** Idempotent per key. Null when every block in the range is taken. */
  allocate(key: string): WorktreePortBlock | null {
    const blocks = this.storage.blocks()
    const existing = readAllocatedBlock(blocks[key])
    if (existing) {
      return existing
    }
    const taken = this.takenStarts()
    for (
      let start = WORKTREE_PORT_RANGE_START;
      start + WORKTREE_PORT_BLOCK_SIZE - 1 <= WORKTREE_PORT_RANGE_END;
      start += WORKTREE_PORT_BLOCK_SIZE
    ) {
      if (!taken.has(start)) {
        const block: WorktreePortBlock = { start, size: WORKTREE_PORT_BLOCK_SIZE }
        blocks[key] = block
        this.storage.changed()
        return block
      }
    }
    return null
  }

  release(key: string): boolean {
    const blocks = this.storage.blocks()
    if (!blocks[key]) {
      return false
    }
    delete blocks[key]
    this.storage.changed()
    return true
  }

  isExhausted(): boolean {
    const slots = Math.floor(
      (WORKTREE_PORT_RANGE_END - WORKTREE_PORT_RANGE_START + 1) / WORKTREE_PORT_BLOCK_SIZE
    )
    return this.takenStarts().size >= slots
  }

  /** Persisted rows are untrusted JSON, so a malformed one reserves nothing. */
  private takenStarts(): Set<number> {
    return new Set(
      Object.values(this.storage.blocks()).flatMap(
        (block) => readAllocatedBlock(block)?.start ?? []
      )
    )
  }
}

/** The one place the port variables are spelled; empty without a block. */
export function portBlockEnv(block: WorktreePortBlock | null | undefined): Record<string, string> {
  if (!block) {
    return {}
  }
  const value = String(block.start)
  return { PORT: value, QUIRKY_PORT: value, CONDUCTOR_PORT: value }
}

/**
 * Spawn env for a workspace: the block's variables, or none at all. Without a block the inherited
 * values are deleted so a parent process's PORT never reads as this workspace's.
 */
export function applyPortBlockEnv(
  env: Record<string, string>,
  block: WorktreePortBlock | null | undefined
): Record<string, string> {
  const next = { ...env }
  for (const key of PORT_BLOCK_ENV_KEYS) {
    delete next[key]
  }
  return { ...next, ...portBlockEnv(block) }
}

/** The key a git worktree's block is stored under: its durable identity, so folder renames keep it. */
export function worktreePortBlockKey(
  worktreeId: string,
  meta: { hostId?: ExecutionHostId; instanceId?: string } | undefined
): string | null {
  return meta?.hostId && meta.instanceId
    ? canonicalWorktreeIdentity({
        worktreeId,
        executionHostId: meta.hostId,
        instanceId: meta.instanceId
      })
    : null
}

export function folderWorkspacePortBlockKey(folderWorkspaceId: string): string {
  return `folder:${folderWorkspaceId}`
}
