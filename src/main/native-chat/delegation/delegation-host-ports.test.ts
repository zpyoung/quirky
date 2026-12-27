import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalHostDatabase } from '../agent-session-journal/journal-host-database'
import { openTestJournalHostDatabase } from '../agent-session-journal/journal-host-database-test-support'
import type { StructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-host'
import type { ConsultEngine } from '../consult/consult-runs'
import { DelegationLedger } from './delegation-ledger'
import { delegationHostPorts } from './delegation-host-ports'

let folder: string
let database: JournalHostDatabase

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'quirky-delegation-host-ports-'))
  database = openTestJournalHostDatabase(folder)
})

afterEach(() => {
  database.close()
  rmSync(folder, { recursive: true, force: true })
})

function rig(patch: {
  models?: (string | { id: string; contextWindowTokens?: number })[]
  journalThrows?: boolean
  enabled?: boolean
  capMicros?: number | null
}) {
  const readOptions = vi.fn(async () => ({
    models: (patch.models ?? ['lead-model']).map((entry) =>
      typeof entry === 'string' ? { id: entry } : entry
    )
  }))
  const read = vi.fn(async () => ({ origin: 'unknown' as const, models: [] }))
  const conversationJournal = vi.fn(async () => {
    if (patch.journalThrows) {
      throw new Error('journal unreadable')
    }
    return { snapshot: () => ({ items: [] }) }
  })
  const availability = vi.fn(() => ({ agent: 'claude', state: 'available' as const }))
  // SAFETY: only the probe surfaces the routing port touches are faked; the rest is never read.
  const host = {
    readOptions,
    conversationJournal,
    deps: { journalDatabase: database, modelCatalog: { read } }
  } as unknown as StructuredAgentSessionHost
  // SAFETY: only availability is read by the routing port.
  const engine = { ports: { availability } } as unknown as ConsultEngine
  const ports = delegationHostPorts(host, engine, () => ({
    delegationRouting: {
      enabled: patch.enabled ?? true,
      budgetMicros: patch.capMicros ?? null
    }
  }))
  return { ports, readOptions, read, conversationJournal, availability }
}

describe('delegationHostPorts modelRouting', () => {
  it('returns null with zero probes while routing is disabled', async () => {
    const { ports, readOptions, read, conversationJournal, availability } = rig({
      enabled: false,
      capMicros: 1_000_000
    })
    const context = await ports.modelRouting?.('lead-1', 'claude', 'lead-model')
    expect(context).toBeNull()
    expect(readOptions).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    expect(conversationJournal).not.toHaveBeenCalled()
    expect(availability).not.toHaveBeenCalled()
  })

  it('reports no catalog when the host lists no models for the lead agent', async () => {
    const { ports } = rig({ models: [] })
    const context = await ports.modelRouting?.('lead-1', 'claude', 'lead-model')
    expect(context?.catalogKnown).toBe(false)
    // The running lead model is still named, from the chat itself, never from a listing.
    expect(context?.candidates).toEqual([
      expect.objectContaining({ ref: { agent: 'claude', model: 'lead-model' }, available: true })
    ])
  })

  it('carries catalog context limits and keeps absent ones unknown', async () => {
    const { ports } = rig({
      models: [
        { id: 'lead-model', contextWindowTokens: 200_000 },
        { id: 'bare-model' },
        { id: 'neg-model', contextWindowTokens: -5 },
        { id: 'frac-model', contextWindowTokens: 1.5 }
      ]
    })
    const context = await ports.modelRouting?.('lead-1', 'claude', 'lead-model')
    expect(context?.candidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ref: { agent: 'claude', model: 'lead-model' },
          contextWindowTokens: 200_000,
          privacy: null
        }),
        expect.objectContaining({
          ref: { agent: 'claude', model: 'bare-model' },
          contextWindowTokens: null,
          privacy: null
        }),
        expect.objectContaining({
          ref: { agent: 'claude', model: 'neg-model' },
          contextWindowTokens: null
        }),
        expect.objectContaining({
          ref: { agent: 'claude', model: 'frac-model' },
          contextWindowTokens: null
        })
      ])
    )
  })

  it('charges settled delegate spend against the cap', async () => {
    const ledger = new DelegationLedger(() => database, Date.now)
    const root = { id: 'delegation-1', projectKey: 'project:worktree-1' }
    ledger.open(root, { sessionId: 'lead-1', hostId: 'local' }, [
      {
        id: 'reader',
        role: 'required',
        reviews: false,
        workspaceId: 'worktree-1',
        writes: false,
        budgetMicros: 1_000_000
      }
    ])
    ledger.dispatch(root, 'reader')
    ledger.working(root, 'reader', 'session-1')
    ledger.ended(root, 'reader', {
      outcome: 'succeeded',
      proof: 'exited',
      cost: { micros: 400_000, quality: 'reported' }
    })

    const { ports } = rig({ capMicros: 1_000_000 })
    const context = await ports.modelRouting?.('lead-1', 'claude', 'lead-model')
    expect(context?.budgetRemainingMicros).toBe(600_000)
  })

  it('reserves everything under a cap when the lead spend cannot be measured', async () => {
    const { ports } = rig({ capMicros: 1_000_000, journalThrows: true })
    const context = await ports.modelRouting?.('lead-1', 'claude', 'lead-model')
    expect(context?.budgetRemainingMicros).toBe(0)
  })
})
