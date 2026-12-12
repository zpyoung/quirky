export type RewindCheckpointStatus =
  | 'capturing'
  | 'ready'
  | 'restored'
  | 'used'
  | 'missing'
  | 'error'
  | 'stale'
  | 'deleting'

const REWIND_UNDO_ITEM_PREFIX = 'rewind-undo:'

/** The operation's workspace snapshot, taken before file rewind and kept outside the per-turn budget. */
export function rewindUndoItemId(rewindOperationId: string): string {
  return `${REWIND_UNDO_ITEM_PREFIX}${rewindOperationId}`
}

export function isRewindUndoItemId(itemId: string): boolean {
  return itemId.startsWith(REWIND_UNDO_ITEM_PREFIX)
}

export type RewindCheckpointRow = {
  sessionId: string
  itemId: string
  checkpointRef: string
  cwd: string
  gitCommonDir: string | null
  status: RewindCheckpointStatus
  capturedAt: number
}

/** A repository where an authorized permanent delete of this chat still owes its scope cleanup. */
export type RewindCheckpointRetirement = {
  sessionId: string
  cwd: string
  gitCommonDir: string | null
}

export type RewindCheckpointRead =
  | { kind: 'lookup'; sessionId: string; itemId: string }
  | { kind: 'latest-ready'; sessionId: string; cwd: string }
  | { kind: 'latest-rewind-undo'; sessionId: string }
  | { kind: 'list-session'; sessionId: string }
  | { kind: 'count-session'; sessionId: string }
  | { kind: 'list-deleting'; limit: number }
  | { kind: 'list-retirements'; limit: number }
  | { kind: 'filter-deleting'; sessionId: string; itemIds: readonly string[] }
  | { kind: 'select-for-prune'; sessionId: string; itemIds: readonly string[] }
  | { kind: 'list-excess'; sessionId: string; maxReady: number; maxTotal: number }

export type RewindCheckpointReadValues = {
  lookup: RewindCheckpointRow | null
  'latest-ready': RewindCheckpointRow | null
  'latest-rewind-undo': RewindCheckpointRow | null
  'list-session': RewindCheckpointRow[]
  'count-session': number
  'list-deleting': RewindCheckpointRow[]
  'list-retirements': RewindCheckpointRetirement[]
  'filter-deleting': string[]
  'select-for-prune': RewindCheckpointRow[]
  'list-excess': RewindCheckpointRow[]
}

export type RewindCheckpointEffect =
  | { kind: 'upsert'; row: RewindCheckpointRow }
  | {
      kind: 'update-status'
      sessionId: string
      itemId: string
      from: RewindCheckpointStatus
      to: RewindCheckpointStatus
    }
  | {
      kind: 'mark-deleting'
      sessionId: string
      itemIds?: readonly string[]
      capturedAt?: number
      onlyDeleting?: boolean
    }
  | { kind: 'delete-exact'; sessionId: string; itemIds: readonly string[]; onlyDeleting?: boolean }
  | { kind: 'delete-session'; sessionId: string }
  /** Written only inside a committed permanent delete: one entry per repository the chat's rows name. */
  | { kind: 'record-retirement'; sessionId: string; retiredAt: number }
  | { kind: 'delete-retirement'; sessionId: string; cwd?: string }

export type RewindCheckpointEffectValues = {
  upsert: void
  'update-status': boolean
  'mark-deleting': void
  'delete-exact': void
  'delete-session': RewindCheckpointRow[]
  'record-retirement': void
  'delete-retirement': void
}

export type RewindCheckpointStorage = {
  readonly readOnly: boolean
  readonly isClosed: boolean
  read<O extends RewindCheckpointRead>(
    operation: O,
    signal?: AbortSignal
  ): Promise<RewindCheckpointReadValues[O['kind']]>
  write<O extends RewindCheckpointEffect>(
    operation: O
  ): Promise<RewindCheckpointEffectValues[O['kind']]>
}
