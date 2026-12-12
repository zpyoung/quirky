import type { JournalHostDatabase } from '../agent-session-journal/journal-host-database'
import type {
  RewindCheckpointEffect,
  RewindCheckpointEffectValues,
  RewindCheckpointRead,
  RewindCheckpointReadValues,
  RewindCheckpointRetirement,
  RewindCheckpointRow,
  RewindCheckpointStatus,
  RewindCheckpointStorage
} from './rewind-checkpoint-schema'
import {
  applyRewindCheckpointStorage,
  readRewindCheckpointStorage,
  type RewindCheckpointProviderItemIds
} from './rewind-checkpoint-sqlite'

export type {
  RewindCheckpointEffect,
  RewindCheckpointEffectValues,
  RewindCheckpointRead,
  RewindCheckpointReadValues,
  RewindCheckpointRetirement,
  RewindCheckpointRow,
  RewindCheckpointStatus,
  RewindCheckpointStorage
}

/** Rewind checkpoints on the host's one journal connection; each write is its own transaction. */
export function rewindCheckpointStorage(
  database: JournalHostDatabase,
  providerItemIdOf?: RewindCheckpointProviderItemIds
): RewindCheckpointStorage {
  return {
    get readOnly() {
      return database.readOnly
    },
    get isClosed() {
      return database.isClosed
    },
    async read<O extends RewindCheckpointRead>(
      operation: O,
      signal?: AbortSignal
    ): Promise<RewindCheckpointReadValues[O['kind']]> {
      signal?.throwIfAborted()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader evaluates exactly this named operation.
      return readRewindCheckpointStorage(
        database.db,
        operation,
        providerItemIdOf
      ) as RewindCheckpointReadValues[O['kind']]
    },
    async write<O extends RewindCheckpointEffect>(
      operation: O
    ): Promise<RewindCheckpointEffectValues[O['kind']]> {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the effect evaluates exactly this named operation.
      return database.transaction((db) =>
        applyRewindCheckpointStorage(db, operation)
      ) as RewindCheckpointEffectValues[O['kind']]
    }
  }
}
