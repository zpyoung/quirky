import { describe, expect, it } from 'vitest'
import type {
  Known,
  TrajectoryBody,
  TrajectoryContext,
  TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import {
  compareRetentionShadow,
  recommendRetention,
  retentionShadowValue
} from './shadow-retention'

function event(
  id: string,
  body: TrajectoryBody,
  patch: {
    at?: string
    branch?: string | null
    context?: Known<TrajectoryContext>
  } = {}
): TrajectoryEvent {
  // SAFETY: envelope and body are disjoint by construction; only their intersection typechecks.
  return {
    version: 1,
    id,
    revision: 1,
    source: { id: 'log-1', epoch: 'epoch-1', sequence: 1 },
    observedAt: patch.at ?? '2026-12-26T00:00:00.000Z',
    scope: {
      project: 'project-1',
      host: 'host-1',
      objectiveRevision: null,
      session: 'session-1',
      run: 'run-1',
      attempt: 'attempt-1',
      branch: patch.branch === undefined ? 'main' : patch.branch,
      turn: null
    },
    actor: { kind: 'agent', id: null },
    span: `span:${id}`,
    parentSpan: null,
    provenance: { producer: 'test', producerVersion: null, basis: 'observed' },
    snapshot: null,
    coverage: { status: 'complete', missing: [] },
    ...(patch.context ? { context: patch.context } : {}),
    ...body
  } as unknown as TrajectoryEvent
}

const usageBody = {
  type: 'usage' as const,
  inference: 'inf-1',
  model: { provider: 'anthropic', id: 'model-1' },
  retryOf: null,
  charge: 'new' as const,
  tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
  cost: { currency: 'USD', micros: '100', quality: 'estimated' as const }
}

function resultEvent(
  id: string,
  output: string,
  patch: { kind?: 'read' | 'recall'; revision?: string; characters?: number; branch?: string } = {}
): TrajectoryEvent {
  return event(
    id,
    {
      type: 'tool',
      call: `call:${id}`,
      name: 'bash',
      phase: 'ended',
      outcome: 'success',
      durationMs: 1
    } as unknown as TrajectoryBody,
    {
      branch: patch.branch ?? 'main',
      context: {
        version: 1,
        result: {
          kind: patch.kind ?? 'read',
          output,
          source: 'diag-1',
          revision: patch.revision ?? 'rev-1',
          characters: patch.characters ?? 8_000
        }
      }
    }
  )
}

function requestEvent(id: string, evicted: string[], branch = 'main'): TrajectoryEvent {
  return event(id, usageBody as unknown as TrajectoryBody, {
    branch,
    context: {
      version: 1,
      request: { segments: [], messages: 3, shared: { unknown: 'not_reported' }, evicted }
    }
  })
}

function editEvent(id: string, file: string): TrajectoryEvent {
  return event(id, {
    type: 'edit',
    file,
    change: 'modified',
    addedLines: 1,
    removedLines: 1
  } as unknown as TrajectoryBody)
}

function usageEvent(id: string, provider: string): TrajectoryEvent {
  return event(id, {
    ...usageBody,
    model: { provider, id: 'model-1' }
  } as unknown as TrajectoryBody)
}

describe('recommendRetention', () => {
  it('recommends deferring eviction for a repeatedly evicted diagnostic recovered unchanged', () => {
    const events = [
      resultEvent('e1', 'diag-out'),
      requestEvent('e2', ['diag-out']),
      resultEvent('e3', 'diag-out', { kind: 'recall' }),
      requestEvent('e4', ['diag-out']),
      resultEvent('e5', 'diag-out', { kind: 'recall' })
    ]
    const recommendation = recommendRetention(events)
    expect(recommendation.suggestion).toBe('defer_eviction')
    expect(recommendation.outputs).toEqual([
      expect.objectContaining({
        output: 'diag-out',
        recoveries: 2,
        necessaryReads: 0,
        suggestion: 'defer_eviction'
      })
    ])
    expect(recommendation.evidenceIds).toEqual(expect.arrayContaining(['e2', 'e3', 'e4', 'e5']))
    expect(recommendation.projected.tokens).toBe(2_000)
    expect(recommendation.window.events).toBe(5)
  })

  it('does not recommend retention when the file changed and a newer revision was read', () => {
    const events = [
      resultEvent('e1', 'diag-out'),
      requestEvent('e2', ['diag-out']),
      editEvent('e3', 'diag-1'),
      resultEvent('e4', 'diag-out', { revision: 'rev-2' }),
      requestEvent('e5', ['diag-out']),
      resultEvent('e6', 'diag-out', { kind: 'recall', revision: 'rev-2' })
    ]
    const recommendation = recommendRetention(events)
    const output = recommendation.outputs.find((each) => each.output === 'diag-out')
    expect(output?.necessaryReads).toBe(1)
    expect(output?.recoveries).toBeLessThan(2)
    expect(recommendation.suggestion).toBe('none')
  })

  it('protects a user pin that was evicted anyway', () => {
    const events = [resultEvent('e1', 'pinned-out'), requestEvent('e2', ['pinned-out'])]
    const recommendation = recommendRetention(events, {
      pinnedOutputs: new Set(['pinned-out'])
    })
    expect(recommendation.suggestion).toBe('defer_eviction')
    expect(recommendation.outputs[0]).toEqual(
      expect.objectContaining({ pinned: true, reasons: expect.arrayContaining(['pinned_evicted']) })
    )
  })

  it('never recommends retaining a denied artifact', () => {
    const events = [
      resultEvent('e1', 'denied-out'),
      requestEvent('e2', ['denied-out']),
      resultEvent('e3', 'denied-out', { kind: 'recall' }),
      requestEvent('e4', ['denied-out']),
      resultEvent('e5', 'denied-out', { kind: 'recall' })
    ]
    const recommendation = recommendRetention(events, {
      deniedOutputs: new Set(['denied-out'])
    })
    expect(recommendation.suggestion).toBe('none')
    expect(recommendation.evidenceIds).toEqual([])
    expect(recommendation.reasons).toContain('artifact_denied')
  })

  it('treats recovery after a branch switch as stale and suggests a fresh handoff', () => {
    const events = [
      resultEvent('e1', 'diag-out'),
      requestEvent('e2', ['diag-out'], 'feature-a'),
      resultEvent('e3', 'diag-out', { kind: 'recall', branch: 'feature-b' })
    ]
    const recommendation = recommendRetention(events)
    expect(recommendation.suggestion).toBe('fresh_handoff')
    expect(recommendation.outputs[0]?.staleRecoveries).toBe(1)
  })

  it('withdraws the projection when the provider changed mid-window', () => {
    const events = [
      resultEvent('e1', 'diag-out'),
      usageEvent('e2', 'anthropic'),
      requestEvent('e3', ['diag-out']),
      resultEvent('e4', 'diag-out', { kind: 'recall' }),
      usageEvent('e5', 'openai'),
      requestEvent('e6', ['diag-out']),
      resultEvent('e7', 'diag-out', { kind: 'recall' })
    ]
    const recommendation = recommendRetention(events)
    expect(recommendation.suggestion).toBe('none')
    expect(recommendation.reasons).toContain('provider_changed')
  })

  it('suggests summarizing a large result that was evicted and never needed again', () => {
    const events = [resultEvent('e1', 'noise-out'), requestEvent('e2', ['noise-out'])]
    const recommendation = recommendRetention(events)
    expect(recommendation.suggestion).toBe('summarize')
  })

  it('stays at none below the recovery threshold', () => {
    const events = [
      resultEvent('e1', 'diag-out'),
      requestEvent('e2', ['diag-out']),
      resultEvent('e3', 'diag-out', { kind: 'recall' })
    ]
    expect(recommendationOf(events).suggestion).toBe('none')
  })

  it('keeps a reference, rather than deferring, for repeatedly recovered small results', () => {
    const events = [
      resultEvent('e1', 'small-out', { characters: 400 }),
      requestEvent('e2', ['small-out']),
      resultEvent('e3', 'small-out', { kind: 'recall', characters: 400 }),
      requestEvent('e4', ['small-out']),
      resultEvent('e5', 'small-out', { kind: 'recall', characters: 400 })
    ]
    expect(recommendationOf(events).suggestion).toBe('keep_reference')
  })

  it('records unknown context as missing data and prices the projection when a price is known', () => {
    const events = [
      resultEvent('e1', 'diag-out'),
      event('e2', usageBody as unknown as TrajectoryBody, {
        context: { unknown: 'context_not_reported' }
      }),
      requestEvent('e3', ['diag-out']),
      resultEvent('e4', 'diag-out', { kind: 'recall' }),
      requestEvent('e5', ['diag-out']),
      resultEvent('e6', 'diag-out', { kind: 'recall' })
    ]
    const recommendation = recommendRetention(events, {
      pricePerMillionInputMicros: 3_000_000
    })
    expect(recommendation.missing).toContain('context_unknown')
    expect(recommendation.projected.money).toEqual({ currency: 'USD', micros: 6_000 })
  })
})

function recommendationOf(events: readonly TrajectoryEvent[]) {
  return recommendRetention(events)
}

describe('retentionShadowValue', () => {
  it('produces the snapshot retention shape with a deterministic id', () => {
    const events = [
      resultEvent('e1', 'diag-out'),
      requestEvent('e2', ['diag-out']),
      resultEvent('e3', 'diag-out', { kind: 'recall' }),
      requestEvent('e4', ['diag-out']),
      resultEvent('e5', 'diag-out', { kind: 'recall' })
    ]
    const first = retentionShadowValue(recommendRetention(events))
    const second = retentionShadowValue(recommendRetention(events))
    expect(first).toEqual(second)
    expect(first.suggestion).toBe('defer_eviction')
    expect(first.version).toBe(1)
    expect(first.events.length).toBeGreaterThan(0)
    expect(first.id).toMatch(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
  })
})

describe('compareRetentionShadow', () => {
  const deferEviction = recommendRetention([
    resultEvent('e1', 'diag-out'),
    requestEvent('e2', ['diag-out']),
    resultEvent('e3', 'diag-out', { kind: 'recall' }),
    requestEvent('e4', ['diag-out']),
    resultEvent('e5', 'diag-out', { kind: 'recall' })
  ])
  const summarize = recommendRetention([
    resultEvent('e1', 'noise-out'),
    requestEvent('e2', ['noise-out'])
  ])

  it('supports retention advice when the output was in fact re-fetched', () => {
    expect(
      compareRetentionShadow(deferEviction, {
        refetches: 2,
        requestTokens: null,
        cacheReadTokens: null,
        verifiedOutcome: true
      }).verdict
    ).toBe('supported')
  })

  it('contradicts a summarize suggestion when the output was needed verbatim', () => {
    expect(
      compareRetentionShadow(summarize, {
        refetches: 1,
        requestTokens: null,
        cacheReadTokens: null,
        verifiedOutcome: null
      }).verdict
    ).toBe('contradicted')
  })

  it('reads unknown when nobody counted re-fetches, and says so', () => {
    const comparison = compareRetentionShadow(deferEviction, {
      refetches: null,
      requestTokens: null,
      cacheReadTokens: null,
      verifiedOutcome: null
    })
    expect(comparison.verdict).toBe('unknown')
    expect(comparison.notes).toContain('refetches_not_counted')
  })
})
