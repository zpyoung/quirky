import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { JournalHostDatabase } from '../agent-session-journal/journal-host-database'
import { openTestJournalHostDatabase } from '../agent-session-journal/journal-host-database-test-support'
import { createConsultService } from '../consult/consult-service'
import { createConsultRig, LEAD } from '../consult/consult-service.test-support'
import { endDelegatedPrograms } from './delegated-programs'
import { DelegationLedger } from './delegation-ledger'

const ROOT = { id: 'delegation-1', projectKey: 'project:workspace-1' }

let folder: string
let database: JournalHostDatabase

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'quirky-delegated-programs-'))
  database = openTestJournalHostDatabase(folder)
})

afterEach(() => {
  database.close()
  rmSync(folder, { recursive: true, force: true })
})

it('counts a specialist as gone only once its program is proven to have ended', async () => {
  const rig = createConsultRig()
  const { engine } = createConsultService(rig.ports)
  const ledger = new DelegationLedger(() => database, rig.ports.now)
  ledger.open(ROOT, { sessionId: LEAD, hostId: 'local' }, [
    {
      id: 'investigate-1',
      role: 'required',
      reviews: false,
      workspaceId: 'workspace-1',
      writes: false,
      budgetMicros: 1_000_000
    }
  ])
  ledger.dispatch(ROOT, 'investigate-1')
  ledger.working(ROOT, 'investigate-1', 'task-1')
  rig.addRecord('task-1', {
    peerOf: {
      leadSessionId: LEAD,
      peerKey: 'task:investigate-1',
      peer: {
        name: 'Investigate: Read',
        agent: 'claude',
        model: 'standin',
        effort: null,
        color: 'peer-1',
        harnessVersion: null
      },
      lastContextItemId: null,
      retiredAt: null
    }
  })
  let hasExited = false
  const end = () =>
    endDelegatedPrograms(
      {
        engine,
        journalDatabase: () => database,
        workspaceFolder: async () => folder,
        leadModel: async () => null,
        sessionCost: async () => ({ micros: 250_000, quality: 'partial' }),
        hasExited: async () => hasExited
      },
      ledger,
      ROOT
    )

  expect(await end()).toBe(false)
  expect(ledger.delivered(ROOT)).toBe(false)
  expect(rig.closed).toEqual(['task-1'])

  hasExited = true
  expect(await end()).toBe(true)
  expect(ledger.view(ROOT)).toMatchObject({
    budget: { spentMicros: 250_000 },
    children: [{ budgetState: 'uncertain' }]
  })
  expect(ledger.delivered(ROOT)).toBe(true)
})
