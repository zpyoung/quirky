import { describe, expect, it } from 'vitest'
import {
  defaultDelegationRoutingPreferences,
  expectedCostMicros,
  normalizeDelegationRoutingPreferences,
  remainingAfterReservations,
  reservationMicrosFor,
  roleForDelegatedTask,
  routeDelegationModel,
  routingRecordOf,
  sparseDelegationRoutingPreferences,
  type DelegationModelCandidate,
  type DelegationModelRef,
  type DelegationRoutingContext,
  type DelegationRoutingPreferences,
  type DelegationRoutingTask
} from './delegation-model-routing'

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

function task(patch: Partial<DelegationRoutingTask> = {}): DelegationRoutingTask {
  return {
    kind: 'investigate',
    leadAgent: LEAD.agent,
    estimatedInputTokens: 10_000,
    estimatedOutputTokens: 4_096,
    taskBudgetMicros: 5_000_000,
    ...patch
  }
}

function context(patch: Partial<DelegationRoutingContext> = {}): DelegationRoutingContext {
  return {
    preferences: prefs(),
    leadRef: LEAD,
    candidates: [
      candidate(LEAD),
      candidate(CHEAP, { price: { inputPerMillionUsd: 1, outputPerMillionUsd: 2 } })
    ],
    budgetRemainingMicros: null,
    catalogKnown: true,
    ...patch
  }
}

function prefs(patch: Partial<DelegationRoutingPreferences> = {}): DelegationRoutingPreferences {
  // Routing is opt-in in the product default; these tests exercise it switched on.
  return { ...defaultDelegationRoutingPreferences(), enabled: true, ...patch }
}

describe('roleForDelegatedTask', () => {
  it('derives the role from the kind and honours a named role', () => {
    expect(roleForDelegatedTask('review')).toBe('independent_review')
    expect(roleForDelegatedTask('edit')).toBe('implementation')
    expect(roleForDelegatedTask('investigate')).toBe('exploration')
    expect(roleForDelegatedTask('investigate', 'planning')).toBe('planning')
  })
})

describe('explicit pin', () => {
  it('keeps an approved pin even when a role preference names another model', () => {
    const decision = routeDelegationModel(
      task({ pinModel: CHEAP.model }),
      context({ preferences: prefs({ roles: { exploration: [LEAD] } }) })
    )
    expect(decision).toMatchObject({ outcome: 'selected', ref: CHEAP, source: 'pin' })
  })

  it('defers when the pin is not an approved model here, rather than substituting one', () => {
    const decision = routeDelegationModel(task({ pinModel: 'rogue-model' }), context())
    expect(decision).toMatchObject({ outcome: 'deferred', reasons: ['pin_not_approved'] })
  })

  it('defers when the pinned provider is down, rather than substituting one', () => {
    const decision = routeDelegationModel(
      task({ pinModel: CHEAP.model }),
      context({ candidates: [candidate(LEAD), candidate(CHEAP, { available: false })] })
    )
    expect(decision).toMatchObject({ outcome: 'deferred', reasons: ['pin_unavailable'] })
  })
})

describe('role preferences and fallbacks', () => {
  it('picks the first permitted role preference and names the next permitted as fallback', () => {
    const decision = routeDelegationModel(
      task(),
      context({
        preferences: prefs({
          roles: { exploration: [CHEAP] },
          fallback: [OTHER]
        }),
        candidates: [candidate(LEAD), candidate(CHEAP), candidate(OTHER)]
      })
    )
    expect(decision).toMatchObject({
      outcome: 'selected',
      ref: CHEAP,
      source: 'role',
      fallbackRef: OTHER
    })
  })

  it('skips a preference whose credentials are unavailable on this host', () => {
    const decision = routeDelegationModel(
      task(),
      context({
        preferences: prefs({ roles: { exploration: [CHEAP] }, fallback: [OTHER] }),
        candidates: [
          candidate(LEAD),
          candidate(CHEAP, { available: false, problem: 'missing-credential' }),
          candidate(OTHER)
        ]
      })
    )
    expect(decision).toMatchObject({ outcome: 'selected', ref: OTHER, source: 'fallback' })
    if (decision.outcome === 'selected') {
      expect(decision.reasons).toContain('candidate_unavailable')
    }
  })

  it('skips a preference this host does not list at all', () => {
    const decision = routeDelegationModel(
      task(),
      context({ preferences: prefs({ roles: { exploration: [{ agent: 'x', model: 'y' }] } }) })
    )
    expect(decision).toMatchObject({ outcome: 'selected', ref: LEAD, source: 'lead' })
  })

  it('uses the lead model when nothing is configured, and never changes it', () => {
    const ctx = context()
    const before = structuredClone(ctx.leadRef)
    const decision = routeDelegationModel(task(), ctx)
    expect(decision).toMatchObject({ outcome: 'selected', ref: LEAD, source: 'lead' })
    expect(ctx.leadRef).toEqual(before)
  })
})

describe('disabled routing and missing catalog abstain to the legacy pick', () => {
  it('routing off keeps the pin, then the lead, with no budget gate', () => {
    const decision = routeDelegationModel(
      task({ pinModel: 'anything' }),
      context({
        preferences: prefs({ enabled: false }),
        budgetRemainingMicros: 0,
        catalogKnown: false
      })
    )
    expect(decision).toMatchObject({
      outcome: 'selected',
      ref: { agent: LEAD.agent, model: 'anything' },
      source: 'disabled'
    })
  })

  it('enabled routing with no catalog defers instead of bypassing every gate', () => {
    const decision = routeDelegationModel(task(), context({ catalogKnown: false }))
    expect(decision).toMatchObject({ outcome: 'deferred', reasons: ['no_catalog'] })
  })

  it('does not invent the lead as a candidate when the catalog does not list it', () => {
    const decision = routeDelegationModel(task(), context({ candidates: [candidate(CHEAP)] }))
    expect(decision).toMatchObject({ outcome: 'deferred', reasons: ['candidate_unavailable'] })
  })
})

describe('shared budget', () => {
  it('defers every task when the shared budget is exhausted', () => {
    const decision = routeDelegationModel(task(), context({ budgetRemainingMicros: 0 }))
    expect(decision).toMatchObject({ outcome: 'deferred', reasons: ['budget_exhausted'] })
  })

  it('defers when the enforced task budget exceeds what the shared budget has left', () => {
    const decision = routeDelegationModel(
      task(),
      context({
        preferences: prefs({ roles: { exploration: [CHEAP] } }),
        budgetRemainingMicros: 100_000
      })
    )
    expect(decision).toMatchObject({
      outcome: 'deferred',
      reasons: ['cost_over_shared_budget']
    })
  })

  it('never selects an unpriced task on a one-micro remainder', () => {
    const decision = routeDelegationModel(
      task({ pinModel: CHEAP.model }),
      context({
        budgetRemainingMicros: 1,
        candidates: [candidate(LEAD), candidate(CHEAP)]
      })
    )
    expect(decision).toMatchObject({
      outcome: 'deferred',
      reasons: ['cost_over_shared_budget']
    })
  })

  it('selects the pin at its enforced task budget even when the estimate is higher', () => {
    const decision = routeDelegationModel(
      task({ pinModel: CHEAP.model, taskBudgetMicros: 1 }),
      context()
    )
    expect(decision).toMatchObject({
      outcome: 'selected',
      ref: CHEAP,
      source: 'pin',
      expectedCostMicros: 18_192
    })
  })
})

describe('local-only while routing is off', () => {
  it('fails closed instead of taking the legacy pick', () => {
    const decision = routeDelegationModel(
      task({ localOnly: true, pinModel: LEAD.model }),
      context({ preferences: prefs({ enabled: false }), candidates: [] })
    )
    expect(decision).toMatchObject({
      outcome: 'deferred',
      reasons: ['privacy_local_only']
    })
  })
})

describe('privacy and context', () => {
  it('never sends a local-only task to a remote or unknown-privacy model', () => {
    const decision = routeDelegationModel(
      task({ localOnly: true }),
      context({
        preferences: prefs({ roles: { exploration: [OTHER] } }),
        candidates: [
          candidate(LEAD, { privacy: 'remote' }),
          candidate(OTHER, { privacy: 'remote' })
        ]
      })
    )
    expect(decision).toMatchObject({ outcome: 'deferred', reasons: ['privacy_local_only'] })
  })

  it('allows a local-only task on a proven local model', () => {
    const decision = routeDelegationModel(
      task({ localOnly: true, pinModel: OTHER.model }),
      context({
        candidates: [
          candidate(LEAD),
          candidate({ agent: LEAD.agent, model: OTHER.model }, { privacy: 'local' })
        ]
      })
    )
    expect(decision).toMatchObject({ outcome: 'selected', source: 'pin' })
  })

  it('skips a model whose known context window cannot hold the task', () => {
    const decision = routeDelegationModel(
      task(),
      context({
        preferences: prefs({ roles: { exploration: [CHEAP] } }),
        candidates: [candidate(LEAD), candidate(CHEAP, { contextWindowTokens: 1_000 })]
      })
    )
    expect(decision).toMatchObject({ outcome: 'selected', ref: LEAD, source: 'lead' })
    if (decision.outcome === 'selected') {
      expect(decision.reasons).toContain('insufficient_context')
    }
  })

  it('uses an unknown-price and unknown-context model at low risk rather than deferring', () => {
    const decision = routeDelegationModel(
      task({ risk: 'low', pinModel: CHEAP.model }),
      context({ candidates: [candidate(LEAD), candidate(CHEAP)] })
    )
    expect(decision).toMatchObject({ outcome: 'selected', expectedCostMicros: null })
    if (decision.outcome === 'selected') {
      expect(decision.reasons).toContain('unknown_price')
    }
  })
})

describe('high risk prefers known context and price', () => {
  it('picks a later known model over an earlier unknown one', () => {
    const decision = routeDelegationModel(
      task({ risk: 'high' }),
      context({
        preferences: prefs({ roles: { exploration: [OTHER] }, fallback: [CHEAP] }),
        candidates: [
          candidate(LEAD),
          candidate(CHEAP, {
            contextWindowTokens: 200_000,
            price: { inputPerMillionUsd: 1, outputPerMillionUsd: 2 }
          }),
          candidate(OTHER)
        ]
      })
    )
    expect(decision).toMatchObject({ outcome: 'selected', ref: CHEAP, source: 'fallback' })
  })
})

describe('reviewer independence', () => {
  it('never routes a review to the model that wrote the subject edit', () => {
    const decision = routeDelegationModel(
      task({
        kind: 'review',
        subjectModelRef: LEAD,
        pinModel: LEAD.model
      }),
      context()
    )
    expect(decision).toMatchObject({
      outcome: 'deferred',
      reasons: ['reviewer_is_subject_author']
    })
  })

  it('routes a review to a different permitted model and records the skip', () => {
    const decision = routeDelegationModel(
      task({ kind: 'review', subjectModelRef: CHEAP }),
      context({
        preferences: prefs({ roles: { independent_review: [CHEAP] }, fallback: [OTHER] }),
        candidates: [candidate(LEAD), candidate(CHEAP), candidate(OTHER)]
      })
    )
    expect(decision).toMatchObject({ outcome: 'selected', ref: OTHER, source: 'fallback' })
    if (decision.outcome === 'selected') {
      expect(decision.reasons).toContain('reviewer_is_subject_author')
    }
  })

  it('does not count an unavailable reviewer as a pass: the task defers', () => {
    const decision = routeDelegationModel(
      task({ kind: 'review', subjectModelRef: LEAD }),
      context({
        preferences: prefs({ roles: { independent_review: [CHEAP] } }),
        candidates: [candidate(LEAD), candidate(CHEAP, { available: false })]
      })
    )
    expect(decision.outcome).toBe('deferred')
  })
})

describe('renamed review', () => {
  it('still excludes the subject author when a review names another role', () => {
    const decision = routeDelegationModel(
      task({
        kind: 'review',
        role: 'planning',
        subjectPresent: true,
        subjectModelRef: LEAD,
        pinModel: LEAD.model
      }),
      context()
    )
    expect(decision).toMatchObject({
      outcome: 'deferred',
      reasons: ['reviewer_is_subject_author']
    })
  })

  it('still defers on an unknown subject author when a review names another role', () => {
    const decision = routeDelegationModel(
      task({ kind: 'review', role: 'planning', subjectPresent: true, subjectModelRef: null }),
      context()
    )
    expect(decision).toMatchObject({
      outcome: 'deferred',
      reasons: ['subject_author_unknown']
    })
  })

  it('does not treat a non-review task named independent_review as a review', () => {
    const decision = routeDelegationModel(
      task({
        kind: 'edit',
        role: 'independent_review',
        subjectPresent: true,
        subjectModelRef: LEAD,
        pinModel: LEAD.model
      }),
      context()
    )
    expect(decision).toMatchObject({ outcome: 'selected', ref: LEAD, source: 'pin' })
  })
})

describe('unknown subject author', () => {
  it('defers a review whose subject author model is unknown', () => {
    const decision = routeDelegationModel(
      task({ kind: 'review', subjectPresent: true, subjectModelRef: null }),
      context()
    )
    expect(decision).toMatchObject({
      outcome: 'deferred',
      reasons: ['subject_author_unknown']
    })
  })

  it('allows a workspace review with no subject', () => {
    const decision = routeDelegationModel(
      task({ kind: 'review', subjectPresent: false, subjectModelRef: null }),
      context()
    )
    expect(decision.outcome).toBe('selected')
  })
})

describe('expected cost', () => {
  it('prices input and output tokens, and treats flat models as no marginal cost', () => {
    expect(
      expectedCostMicros(
        candidate(CHEAP, { price: { inputPerMillionUsd: 2, outputPerMillionUsd: 10 } }),
        task()
      )
    ).toBe(20_000 + 40_960)
    expect(expectedCostMicros(candidate(CHEAP, { flat: true }), task())).toBe(0)
    expect(expectedCostMicros(candidate(CHEAP), task())).toBeNull()
  })
})

describe('anonymized routing record', () => {
  it('carries role, reasons, models and cost only', () => {
    const routingTask = task({ pinModel: CHEAP.model })
    const decision = routeDelegationModel(routingTask, context())
    const record = routingRecordOf(routingTask, decision)
    expect(record).toEqual({
      role: 'exploration',
      source: 'pin',
      reasons: ['explicit_pin'],
      agent: CHEAP.agent,
      model: CHEAP.model,
      fallbackModel: null,
      expectedCostMicros: 18_192
    })
    expect(Object.keys(record ?? {}).sort()).toEqual(
      ['agent', 'expectedCostMicros', 'fallbackModel', 'model', 'reasons', 'role', 'source'].sort()
    )
  })

  it('records nothing for a deferred task', () => {
    const routingTask = task()
    const decision = routeDelegationModel(routingTask, context({ budgetRemainingMicros: 0 }))
    expect(routingRecordOf(routingTask, decision)).toBeNull()
  })
})

describe('normalizeDelegationRoutingPreferences', () => {
  it('stays sparse while untouched so defaults are never copied into snapshots', () => {
    expect(sparseDelegationRoutingPreferences(undefined)).toBeUndefined()
    expect(
      sparseDelegationRoutingPreferences({
        enabled: false,
        roles: {},
        fallback: [],
        budgetMicros: null
      })
    ).toBeUndefined()
    expect(sparseDelegationRoutingPreferences({ enabled: true })?.enabled).toBe(true)
    expect(sparseDelegationRoutingPreferences({ shadowRetention: true })?.shadowRetention).toBe(
      true
    )
  })

  it('salvages unreadable input to the default, with routing off and shadow off', () => {
    expect(normalizeDelegationRoutingPreferences(undefined)).toEqual(
      defaultDelegationRoutingPreferences()
    )
    expect(normalizeDelegationRoutingPreferences('nope')).toEqual(
      defaultDelegationRoutingPreferences()
    )
  })

  it('keeps only known roles, valid refs and a positive budget', () => {
    const normalized = normalizeDelegationRoutingPreferences({
      enabled: false,
      shadowRetention: true,
      roles: {
        exploration: [CHEAP, { agent: '', model: 'x' }, 'junk', CHEAP],
        unknown_role: [CHEAP]
      },
      fallback: [OTHER],
      budgetMicros: -5
    })
    expect(normalized.enabled).toBe(false)
    expect(normalized.shadowRetention).toBe(true)
    expect(normalized.roles).toEqual({ exploration: [CHEAP] })
    expect(normalized.fallback).toEqual([OTHER])
    expect(normalized.budgetMicros).toBeNull()
  })
})

describe('shared-budget reservations', () => {
  it('holds back the whole enforced task budget, priced or not', () => {
    expect(reservationMicrosFor(500, 1_000_000)).toBe(1_000_000)
    expect(reservationMicrosFor(null, 1_000_000)).toBe(1_000_000)
    expect(remainingAfterReservations(1_000_000, 300_000)).toBe(700_000)
    expect(remainingAfterReservations(null, 300_000)).toBeNull()
  })

  it('defers the next delegate once an unpriced first task has reserved the whole cap', () => {
    const remaining = remainingAfterReservations(1_000_000, reservationMicrosFor(null, 1_000_000))
    const decision = routeDelegationModel(
      task({ pinModel: CHEAP.model }),
      context({
        budgetRemainingMicros: remaining,
        candidates: [candidate(LEAD), candidate(CHEAP)]
      })
    )
    expect(decision).toMatchObject({ outcome: 'deferred', reasons: ['budget_exhausted'] })
  })

  it('skips a cross-provider preference whose availability is not proven', () => {
    const decision = routeDelegationModel(
      task(),
      context({
        preferences: prefs({ roles: { exploration: [OTHER] } }),
        candidates: [
          candidate(LEAD),
          candidate(OTHER, { available: false, problem: 'availability-not-proven' })
        ]
      })
    )
    expect(decision).toMatchObject({ outcome: 'selected', ref: LEAD, source: 'lead' })
  })
})
