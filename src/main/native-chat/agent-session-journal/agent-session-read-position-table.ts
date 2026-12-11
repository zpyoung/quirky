// One durable read position per owner and chat, beside the journal rather than in it: marking a
// reply read is not a chat event, and no journal epoch or replay should carry it.

import type Database from '../../sqlite/sync-database'
import {
  AgentSessionReadPositionSchema,
  advancesAgentSessionReadPosition,
  type AgentSessionReadPosition
} from '../../../shared/agent-session-read-position'
import type { JournalHostDatabase } from './journal-host-database'

/** Quirky has one owner; every device paired to this host reads and writes the owner's place. */
export const AGENT_SESSION_READ_POSITION_OWNER = 'owner'

export const AGENT_SESSION_READ_POSITION_TABLE = 'agent_session_read_positions'

/** Additive: an older build never reads it, and its rows leave the schema version alone. */
export function createAgentSessionReadPositionTable(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${AGENT_SESSION_READ_POSITION_TABLE} (
    session_id    TEXT NOT NULL,
    owner         TEXT NOT NULL,
    position_json TEXT NOT NULL,
    PRIMARY KEY (session_id, owner)
  )`)
}

export type AgentSessionReadPositionStore = {
  read(owner: string, sessionId: string): AgentSessionReadPosition | null
  /** Stores `candidate` when it advances what is stored, in one transaction; returns what is
   *  stored afterwards. */
  advance(
    owner: string,
    sessionId: string,
    candidate: AgentSessionReadPosition
  ): AgentSessionReadPosition | null
}

function decode(row: unknown): AgentSessionReadPosition | null {
  if (!row || typeof row !== 'object' || !('position_json' in row)) {
    return null
  }
  try {
    const parsed = AgentSessionReadPositionSchema.safeParse(JSON.parse(String(row.position_json)))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function isMissingReadPositionTable(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === 'ERR_SQLITE_ERROR' &&
    error.message.startsWith(`no such table: ${AGENT_SESSION_READ_POSITION_TABLE}`)
  )
}

type ReadPositionDatabase = Pick<JournalHostDatabase, 'readOnly' | 'db' | 'transaction'>

export class AgentSessionReadPositionTable implements AgentSessionReadPositionStore {
  /** Resolved per call: the host's database is bound after this table is built. */
  constructor(private readonly databaseFor: () => ReadPositionDatabase) {}

  private get database(): ReadPositionDatabase {
    return this.databaseFor()
  }

  read(owner: string, sessionId: string): AgentSessionReadPosition | null {
    try {
      return this.select(this.database.db, owner, sessionId)
    } catch (error) {
      // a database a newer Quirky wrote opens read-only, unmigrated, and may lack the table
      if (isMissingReadPositionTable(error)) {
        return null
      }
      throw error
    }
  }

  advance(
    owner: string,
    sessionId: string,
    candidate: AgentSessionReadPosition
  ): AgentSessionReadPosition | null {
    if (this.database.readOnly) {
      return this.read(owner, sessionId)
    }
    return this.database.transaction((db) => {
      const stored = this.select(db, owner, sessionId)
      if (!advancesAgentSessionReadPosition(stored, candidate)) {
        return stored
      }
      db.prepare(
        `INSERT INTO ${AGENT_SESSION_READ_POSITION_TABLE} (session_id, owner, position_json)
         VALUES (?, ?, ?)
         ON CONFLICT (session_id, owner) DO UPDATE SET position_json = excluded.position_json`
      ).run(sessionId, owner, JSON.stringify(candidate))
      return candidate
    })
  }

  private select(
    db: Database.Database,
    owner: string,
    sessionId: string
  ): AgentSessionReadPosition | null {
    return decode(
      db
        .prepare(
          `SELECT position_json FROM ${AGENT_SESSION_READ_POSITION_TABLE}
           WHERE session_id = ? AND owner = ?`
        )
        .get(sessionId, owner)
    )
  }
}
