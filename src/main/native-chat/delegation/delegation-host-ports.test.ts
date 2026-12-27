import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalHostDatabase } from '../agent-session-journal/journal-host-database'
import { openTestJournalHostDatabase } from '../agent-session-journal/journal-host-database-test-support'
import type { StructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-host'
import type { ConsultEngine } from '../consult/consult-runs'
import { routeDelegationModel } from '../../../shared/delegation/delegation-model-routing'
import { AGENT_MODEL_CATALOG_FRESH_MS } from '../agent-model-catalog/agent-model-catalog-store'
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

type ListedModel = { id: string; contextWindowTokens?: number; endpointLocality?: string }

function rig(patch: {
  models?: (string | ListedModel)[]
  catalog?: { fetchedAt: number; models: ListedModel[] }
  fallback?: { agent: string; model: string }[]
  journalThrows?: boolean
  enabled?: boolean
  capMicros?: number | null
}) {
  const readOptions = vi.fn(async () => ({
    models: (patch.models ?? ['lead-model']).map((entry) =>
      typeof entry === 'string' ? { id: entry } : entry
    )
  }))
  const read = vi.fn(async () =>
    patch.catalog
      ? {
          origin: 'probe' as const,
          fetchedAt: patch.catalog.fetchedAt,
          models: patch.catalog.models.map((model) => ({
            label: model.id,
            isDefault: false,
            efforts: [],
            ...model
          }))
        }
      : { origin: 'unknown' as const, models: [] }
  )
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
      budgetMicros: patch.capMicros ?? null,
      ...(patch.fallback ? { fallback: patch.fallback } : {})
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

  it('carries only the host-stated local claim from a listing', async () => {
    const { ports } = rig({
      models: [
        { id: 'local-model', endpointLocality: 'local' },
        { id: 'bogus-model', endpointLocality: 'remote' },
        { id: 'plain-model' }
      ]
    })
    const context = await ports.modelRouting?.('lead-1', 'claude', 'lead-model')
    expect(context?.candidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ref: { agent: 'claude', model: 'local-model' },
          privacy: 'local'
        }),
        expect.objectContaining({
          ref: { agent: 'claude', model: 'bogus-model' },
          privacy: null
        }),
        expect.objectContaining({
          ref: { agent: 'claude', model: 'plain-model' },
          privacy: null
        })
      ])
    )
  })

  it('reads disagreeing duplicate locality rows as unknown, agreeing ones as local', async () => {
    const { ports } = rig({
      models: [
        { id: 'dup-model', endpointLocality: 'local' },
        { id: 'dup-model' },
        { id: 'agree-model', endpointLocality: 'local' },
        { id: 'agree-model', endpointLocality: 'local' }
      ]
    })
    const context = await ports.modelRouting?.('lead-1', 'claude', 'lead-model')
    const privacyOf = (model: string) =>
      context?.candidates
        .filter((candidate) => candidate.ref.model === model)
        .map((candidate) => candidate.privacy)
    expect(privacyOf('dup-model')).toEqual([null, null])
    expect(privacyOf('agree-model')).toEqual(['local', 'local'])
  })

  it('trusts catalog locality only while its listing is fresh', async () => {
    const listed = [{ id: 'local-codex', endpointLocality: 'local' }]
    const fallback = [{ agent: 'codex', model: 'local-codex' }]
    const fresh = rig({
      fallback,
      catalog: { fetchedAt: Date.now(), models: listed }
    }).ports
    const freshContext = await fresh.modelRouting?.('lead-1', 'claude', 'lead-model')
    expect(freshContext?.candidates).toContainEqual(
      expect.objectContaining({
        ref: { agent: 'codex', model: 'local-codex' },
        privacy: 'local'
      })
    )
    const stale = rig({
      fallback,
      catalog: { fetchedAt: Date.now() - AGENT_MODEL_CATALOG_FRESH_MS - 1, models: listed }
    }).ports
    const staleContext = await stale.modelRouting?.('lead-1', 'claude', 'lead-model')
    expect(staleContext?.candidates).toContainEqual(
      expect.objectContaining({
        ref: { agent: 'codex', model: 'local-codex' },
        privacy: null
      })
    )
  })

  it('permits a local-only task on proven evidence at the routing caller, and defers without it', async () => {
    const task = {
      kind: 'edit' as const,
      leadAgent: 'claude',
      localOnly: true,
      estimatedInputTokens: 10,
      estimatedOutputTokens: 10,
      taskBudgetMicros: 1_000_000
    }
    const proven = rig({ models: [{ id: 'lead-model', endpointLocality: 'local' }] }).ports
    const provenContext = await proven.modelRouting?.('lead-1', 'claude', 'lead-model')
    expect(provenContext ? routeDelegationModel(task, provenContext) : null).toMatchObject({
      outcome: 'selected',
      ref: { agent: 'claude', model: 'lead-model' }
    })
    const unproven = rig({ models: ['lead-model'] }).ports
    const unprovenContext = await unproven.modelRouting?.('lead-1', 'claude', 'lead-model')
    expect(unprovenContext ? routeDelegationModel(task, unprovenContext) : null).toMatchObject({
      outcome: 'deferred',
      reasons: ['privacy_local_only']
    })
  })
})
