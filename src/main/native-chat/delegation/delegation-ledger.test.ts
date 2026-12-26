import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  LIFECYCLE_STORIES,
  playLifecycleStory
} from '../../../shared/delegation/delegation-lifecycle-stories'
import type { JournalHostDatabase } from '../agent-session-journal/journal-host-database'
import { openTestJournalHostDatabase } from '../agent-session-journal/journal-host-database-test-support'
import { DelegationLedger, type LedgerTask } from './delegation-ledger'
import { ledgerLifecycle } from './delegation-ledger.test-support'

const ROOT = { id: 'delegation-1', projectKey: 'project:worktree-1' }
const LEAD = { sessionId: 'lead', hostId: 'local' }
const READER: LedgerTask = {
  id: 'reader',
  role: 'required',
  reviews: false,
  workspaceId: 'worktree-1',
  writes: false,
  budgetMicros: 1_000_000
}

let folder: string
let database: JournalHostDatabase

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'quirky-delegation-ledger-'))
  database = openTestJournalHostDatabase(folder)
})

afterEach(() => {
  database.close()
  rmSync(folder, { recursive: true, force: true })
})

const ledger = (): DelegationLedger => new DelegationLedger(() => database, Date.now)

describe('the shared delegation lifecycle on the host’s record', () => {
  it.each(LIFECYCLE_STORIES)('$title', async (story) => {
    const { seen, expected } = await playLifecycleStory(story, ledgerLifecycle(database))
    expect(seen).toEqual(expected)
  })
})

describe('DelegationLedger', () => {
  it('owes a delegation across a restart until it is delivered, and never again', () => {
    const before = ledger()
    before.open(ROOT, LEAD, [READER])
    before.dispatch(ROOT, READER.id)
    before.working(ROOT, READER.id, 'session-1')

    const after = ledger()
    expect(after.owed()).toEqual([{ ...ROOT, leadSessionId: 'lead' }])
    after.resume(ROOT)
    expect(after.delivered(ROOT)).toBe(false)
    after.ended(ROOT, READER.id, { outcome: 'failed', proof: 'exited', cost: null })
    expect(after.delivered(ROOT)).toBe(true)
    expect(after.delivered(ROOT)).toBe(false)
    expect(ledger().owed()).toEqual([])
  })

  it('keeps a delegation open while nobody can say that a program is gone', () => {
    const one = ledger()
    one.open(ROOT, LEAD, [READER])
    one.dispatch(ROOT, READER.id)
    one.working(ROOT, READER.id, 'session-1')
    one.ended(ROOT, READER.id, { outcome: 'failed', proof: null, cost: null })
    expect(one.delivered(ROOT)).toBe(false)
    one.ended(ROOT, READER.id, { outcome: 'failed', proof: 'exited', cost: null })
    expect(one.delivered(ROOT)).toBe(true)
  })

  it('records nothing of a delegation that it refuses in part', () => {
    const writer = { ...READER, writes: true }
    expect(() =>
      ledger().open(ROOT, LEAD, [
        { ...writer, id: 'first' },
        { ...writer, id: 'second' }
      ])
    ).toThrow('workspace-busy')
    expect(ledger().view(ROOT)).toBeNull()
    expect(ledger().owed()).toEqual([])
  })
})

describe('heldMicros across a restart', () => {
  it('holds unsettled bounds, drops them as children settle, and reads the same after restart', () => {
    const WRITER: LedgerTask = { ...READER, id: 'writer', budgetMicros: 2_000_000 }
    const before = ledger()
    before.open(ROOT, LEAD, [READER, WRITER])
    before.dispatch(ROOT, READER.id)
    before.working(ROOT, READER.id, 'session-1')
    before.dispatch(ROOT, WRITER.id)
    before.working(ROOT, WRITER.id, 'session-2')
    const heldAtStart = before.heldMicros(ROOT)
    expect(heldAtStart).toBeGreaterThan(0)

    // A fresh ledger over the same record reads the same hold: this is the restart rehydrate.
    expect(ledger().heldMicros(ROOT)).toBe(heldAtStart)
    expect(ledger().owed()).toEqual([{ ...ROOT, leadSessionId: 'lead' }])

    before.ended(ROOT, READER.id, {
      outcome: 'succeeded',
      proof: 'exited',
      cost: { micros: 500_000, quality: 'reported' }
    })
    const heldAfterOne = before.heldMicros(ROOT)
    expect(heldAfterOne).toBeLessThan(heldAtStart)
    expect(ledger().heldMicros(ROOT)).toBe(heldAfterOne)

    before.ended(ROOT, WRITER.id, {
      outcome: 'succeeded',
      proof: 'exited',
      cost: { micros: 100, quality: 'reported' }
    })
    expect(before.delivered(ROOT)).toBe(true)
    expect(before.heldMicros(ROOT)).toBe(0)
    expect(before.owed()).toEqual([])
  })
})

describe('settled delegate spend', () => {
  it('charges settled spend to the lead across closed trees, and nobody else', () => {
    const WRITER: LedgerTask = { ...READER, id: 'writer', budgetMicros: 2_000_000 }
    const before = ledger()
    before.open(ROOT, LEAD, [READER, WRITER])
    before.dispatch(ROOT, READER.id)
    before.working(ROOT, READER.id, 'session-1')
    before.dispatch(ROOT, WRITER.id)
    before.working(ROOT, WRITER.id, 'session-2')
    before.ended(ROOT, READER.id, {
      outcome: 'succeeded',
      proof: 'exited',
      cost: { micros: 400_000, quality: 'reported' }
    })
    expect(before.spentMicrosForLead('lead')).toBe(400_000)
    expect(before.spentMicrosForLead('someone-else')).toBe(0)

    before.ended(ROOT, WRITER.id, {
      outcome: 'succeeded',
      proof: 'exited',
      cost: { micros: 100_000, quality: 'reported' }
    })
    expect(before.delivered(ROOT)).toBe(true)
    // Closed trees still count: the spend already happened against the shared cap.
    expect(ledger().spentMicrosForLead('lead')).toBe(500_000)
  })
})
