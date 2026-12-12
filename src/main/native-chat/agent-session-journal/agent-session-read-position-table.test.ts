import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentSessionReadPosition } from '../../../shared/agent-session-read-position'
import { openTestAgentSessionRecordStore } from '../../runtime/agent-session-record-store-test-harness'
import {
  AGENT_SESSION_READ_POSITION_OWNER as OWNER,
  AGENT_SESSION_READ_POSITION_TABLE,
  AgentSessionReadPositionTable
} from './agent-session-read-position-table'
import {
  closeTestJournalHostDatabase,
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from './journal-host-database-test-support'

const directories: string[] = []

function stateDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'read-position-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  closeTestJournalHostDatabases()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const at = (itemId: string, sequence: number): AgentSessionReadPosition => ({
  epoch: 'e1',
  itemId,
  position: { sequence, index: 0 }
})

function tableIn(directory: string): AgentSessionReadPositionTable {
  return new AgentSessionReadPositionTable(() => openTestJournalHostDatabase(directory))
}

describe('AgentSessionReadPositionTable', () => {
  it('keeps the furthest reply across a host restart and never moves back', () => {
    const directory = stateDirectory()
    tableIn(directory).advance(OWNER, 's1', at('r2', 2))
    closeTestJournalHostDatabase(directory)
    const reopened = tableIn(directory)
    expect(reopened.read(OWNER, 's1')).toEqual(at('r2', 2))
    expect(reopened.advance(OWNER, 's1', at('r1', 1))).toEqual(at('r2', 2))
    expect(reopened.advance(OWNER, 's1', at('r3', 3))).toEqual(at('r3', 3))
  })

  it('is cleared when the chat is deleted', async () => {
    const directory = stateDirectory()
    const table = tableIn(directory)
    table.advance(OWNER, 's1', at('r2', 2))
    table.advance(OWNER, 's2', at('r5', 5))
    await (await openTestAgentSessionRecordStore(directory)).purgeConversation('s1')
    expect(table.read(OWNER, 's1')).toBeNull()
    expect(table.read(OWNER, 's2')).toEqual(at('r5', 5))
  })

  it('reads a database without the table as nothing stored', () => {
    const database = openTestJournalHostDatabase(stateDirectory())
    database.db.exec(`DROP TABLE ${AGENT_SESSION_READ_POSITION_TABLE}`)
    expect(new AgentSessionReadPositionTable(() => database).read(OWNER, 's1')).toBeNull()
  })

  it('surfaces a failed read instead of reporting nothing stored', () => {
    const database = openTestJournalHostDatabase(stateDirectory())
    const table = new AgentSessionReadPositionTable(() => database)
    table.advance(OWNER, 's1', at('r2', 2))
    database.close()
    expect(() => table.read(OWNER, 's1')).toThrow(/closed/)
  })
})
