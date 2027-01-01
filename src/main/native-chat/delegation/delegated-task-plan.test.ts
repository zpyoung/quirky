import { describe, expect, it } from 'vitest'
import type { DelegatedTaskRequest } from '../../../shared/delegation/delegated-task'
import {
  defaultDelegationRoutingPreferences,
  type DelegationModelCandidate,
  type DelegationModelRef,
  type DelegationRoutingContext
} from '../../../shared/delegation/delegation-model-routing'
import {
  ReservationLedger,
  resolveDelegationRefs,
  routePeersOrRefusal
} from './delegated-task-plan'
import type { DelegatedTaskPlan, DelegationHostPorts } from './delegated-task-run'
import { LEAD_RUN_ROOT_PREFIX } from './delegation-ledger'

const LEAD: DelegationModelRef = { agent: 'claude', model: 'lead-model' }
const CHEAP: DelegationModelRef = { agent: 'claude', model: 'cheap-model' }
const OTHER: DelegationModelRef = { agent: 'codex', model: 'other-model' }

function candidate(
  ref: DelegationModelRef,
  patch: Partial<DelegationModelCandidate> = {}
): DelegationModelCandidate {
  return {
    ref,
    available: true,
    contextWindowTokens: null,
    privacy: null,
    price: null,
    flat: false,
    ...patch
  }
}

function context(patch: Partial<DelegationRoutingContext> = {}): DelegationRoutingContext {
  return {
    preferences: { ...defaultDelegationRoutingPreferences(), enabled: true },
    leadRef: LEAD,
    candidates: [candidate(LEAD), candidate(CHEAP), candidate(OTHER)],
    budgetRemainingMicros: null,
    catalogKnown: true,
    ...patch
  }
}

function plan(id: string, patch: Partial<DelegatedTaskRequest> = {}): DelegatedTaskPlan {
  return {
    id,
    request: {
      kind: 'investigate',
      title: 'Read',
      question: 'What does it do?',
      deliverable: 'one line',
      paths: [],
      minutes: 10,
      budgetUsd: 1,
      ...patch
    },
    tools: ['read'],
    subject: null
  }
}

describe('routePeersOrRefusal admission', () => {
  it('holds the bound synchronously, so a parallel dispatch cannot spend the same micros', async () => {
    const ledger = new ReservationLedger()
    let releaseGate: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    const slow = routePeersOrRefusal(
      {
        modelRouting: async () => {
          await gate
          return context({ budgetRemainingMicros: 1_000_000 })
        }
      },
      [plan('task-a')],
      'lead',
      LEAD.agent,
      LEAD.model,
      ledger
    )
    // Admission already happened, before the slow resolution finished.
    expect(ledger.reservedFor('lead')).toBe(1_000_000)

    const second = await routePeersOrRefusal(
      { modelRouting: async () => context({ budgetRemainingMicros: 1_000_000 }) },
      [plan('task-b')],
      'lead',
      LEAD.agent,
      LEAD.model,
      ledger
    )
    expect(second).toContain('budget is exhausted')
    expect(ledger.reservedFor('lead')).toBe(1_000_000)

    releaseGate()
    const first = await slow
    if (typeof first === 'string') {
      throw new Error(`first dispatch refused: ${first}`)
    }
    expect(first.peers).toHaveLength(1)
    expect(ledger.reservedFor('lead')).toBe(1_000_000)
    first.release()
    expect(ledger.reservedFor('lead')).toBe(0)
    first.release()
    expect(ledger.reservedFor('lead')).toBe(0)
  })

  it('releases the admission when routing defers the task', async () => {
    const ledger = new ReservationLedger()
    const refused = await routePeersOrRefusal(
      { modelRouting: async () => context({ budgetRemainingMicros: 0 }) },
      [plan('task-a')],
      'lead',
      LEAD.agent,
      LEAD.model,
      ledger
    )
    expect(refused).toContain('budget is exhausted')
    expect(ledger.reservedFor('lead')).toBe(0)
  })

  it('defers and releases the admission when the routing port fails, never falling back', async () => {
    const ledger = new ReservationLedger()
    const routed = await routePeersOrRefusal(
      {
        modelRouting: async () => {
          throw new Error('catalog exploded')
        }
      },
      [plan('task-a')],
      'lead',
      LEAD.agent,
      LEAD.model,
      ledger
    )
    expect(routed).toContain('couldn’t check the approved models')
    expect(ledger.reservedFor('lead')).toBe(0)
  })

  it('serializes two paid delegates against one shared cap within a delegation', async () => {
    const resolved = await resolveDelegationRefs(
      { modelRouting: async () => context({ budgetRemainingMicros: 1_000_000 }) },
      [plan('task-a'), plan('task-b')],
      'lead',
      LEAD.agent,
      LEAD.model
    )
    expect(resolved).toContain('budget is exhausted')
  })

  it('defers a review whose subject author model is unknown', async () => {
    const subject = {
      id: 'edit-1',
      title: 'Edit',
      proposal: { base: 'a'.repeat(40), tree: 'b'.repeat(40), files: ['src/x.ts'], patch: 'p' },
      modelRef: null
    }
    const review = { ...plan('review-1', { kind: 'review' }), subject }
    const resolved = await resolveDelegationRefs(
      { modelRouting: async () => context() },
      [review],
      'lead',
      LEAD.agent,
      LEAD.model
    )
    expect(resolved).toContain('author model of the review subject is unknown')
  })
})

describe('independent review lineage', () => {
  const subject = {
    id: 'edit-1',
    title: 'Edit',
    proposal: { base: 'a'.repeat(40), tree: 'b'.repeat(40), files: ['src/x.ts'], patch: 'p' },
    modelRef: CHEAP
  }

  it('never routes the review to the model that wrote the subject edit', async () => {
    const ports: Pick<DelegationHostPorts, 'modelRouting'> = {
      modelRouting: async () =>
        context({
          preferences: {
            ...defaultDelegationRoutingPreferences(),
            enabled: true,
            roles: { independent_review: [CHEAP] },
            fallback: [OTHER]
          }
        })
    }
    const review = { ...plan('review-1', { kind: 'review' }), subject }
    const resolved = await resolveDelegationRefs(ports, [review], 'lead', LEAD.agent, LEAD.model)
    if (typeof resolved === 'string') {
      throw new Error(`review refused: ${resolved}`)
    }
    expect(resolved.refs.get('review-1')).toEqual(OTHER)
  })

  it('defers the review when the subject author is the only permitted model', async () => {
    const ports: Pick<DelegationHostPorts, 'modelRouting'> = {
      modelRouting: async () =>
        context({
          leadRef: CHEAP,
          candidates: [candidate(CHEAP)],
          preferences: {
            ...defaultDelegationRoutingPreferences(),
            enabled: true,
            roles: { independent_review: [CHEAP] }
          }
        })
    }
    const review = { ...plan('review-1', { kind: 'review' }), subject }
    const resolved = await resolveDelegationRefs(ports, [review], 'lead', LEAD.agent, CHEAP.model)
    expect(resolved).toContain('can’t be delegated')
  })
})

describe('contradictory review role via the planner', () => {
  it('excludes the subject author even when the review names planning', async () => {
    const subject = {
      id: 'edit-1',
      title: 'Edit',
      proposal: { base: 'a'.repeat(40), tree: 'b'.repeat(40), files: ['src/x.ts'], patch: 'p' },
      modelRef: CHEAP
    }
    const ports: Pick<DelegationHostPorts, 'modelRouting'> = {
      modelRouting: async () =>
        context({
          preferences: {
            ...defaultDelegationRoutingPreferences(),
            enabled: true,
            roles: { planning: [CHEAP] },
            fallback: [OTHER]
          }
        })
    }
    const review = { ...plan('review-1', { kind: 'review', role: 'planning' }), subject }
    const resolved = await resolveDelegationRefs(ports, [review], 'lead', LEAD.agent, LEAD.model)
    if (typeof resolved === 'string') {
      throw new Error(`review refused: ${resolved}`)
    }
    expect(resolved.refs.get('review-1')).toEqual(OTHER)
  })
})

describe('local-only on the legacy path', () => {
  it('refuses without a routing port, even with a named pin', async () => {
    const resolved = await resolveDelegationRefs(
      {},
      [plan('task-a', { localOnly: true, model: 'named-model' })],
      'lead',
      LEAD.agent,
      LEAD.model
    )
    expect(resolved).toContain('must not run remotely')
  })

  it('refuses when the routing port answers disabled (null)', async () => {
    const resolved = await resolveDelegationRefs(
      { modelRouting: async () => null },
      [plan('task-a', { localOnly: true })],
      'lead',
      LEAD.agent,
      LEAD.model
    )
    expect(resolved).toContain('must not run remotely')
  })

  it('refuses when the routing port is unavailable (throws)', async () => {
    const resolved = await resolveDelegationRefs(
      {
        modelRouting: async () => {
          throw new Error('catalog exploded')
        }
      },
      [plan('task-a', { localOnly: true })],
      'lead',
      LEAD.agent,
      LEAD.model
    )
    expect(resolved).toContain('couldn’t check the approved models')
  })
})

describe('reservation rehydration after a restart', () => {
  it('holds each owed tree once, and releases it exactly', () => {
    const ledger = new ReservationLedger()
    const owed = [
      { id: 'root-1', projectKey: 'p', leadSessionId: 'lead' },
      { id: 'root-2', projectKey: 'p', leadSessionId: 'lead' },
      { id: 'root-3', projectKey: 'p', leadSessionId: 'other' },
      { id: `${LEAD_RUN_ROOT_PREFIX}root-4`, projectKey: 'p', leadSessionId: 'lead' }
    ]
    const held = (root: { id: string }): number =>
      root.id === 'root-3' ? 0 : root.id === 'root-1' ? 2_000_000 : 1_000_000
    ledger.rehydrate(owed, held)
    ledger.rehydrate(owed, held)
    expect(ledger.reservedFor('lead')).toBe(3_000_000)
    expect(ledger.reservedFor('other')).toBe(0)

    ledger.releaseRoot('root-1')
    expect(ledger.reservedFor('lead')).toBe(1_000_000)
    ledger.releaseRoot('root-1')
    ledger.releaseRoot('root-2')
    expect(ledger.reservedFor('lead')).toBe(0)
  })
})

describe('resolveDelegationRefs', () => {
  it('keeps the legacy pick when no routing port is installed', async () => {
    const resolved = await resolveDelegationRefs(
      {},
      [plan('task-a', { model: 'named-model' })],
      'lead',
      LEAD.agent,
      LEAD.model
    )
    if (typeof resolved === 'string') {
      throw new Error(resolved)
    }
    expect(resolved.refs.get('task-a')).toEqual({ agent: LEAD.agent, model: 'named-model' })
    expect(resolved.reservedMicros).toBe(0)
  })

  it('refuses with the model question when routing is absent and no model is known', async () => {
    const resolved = await resolveDelegationRefs({}, [plan('task-a')], 'lead', LEAD.agent, null)
    expect(resolved).toContain('know your model yet')
  })
})
