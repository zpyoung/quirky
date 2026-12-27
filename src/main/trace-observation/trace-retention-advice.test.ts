import { describe, expect, it } from 'vitest'
import type {
  Known,
  TrajectoryBody,
  TrajectoryContext,
  TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import { requestContext } from './trace-cost-test-fixture'
import { retentionAdvice } from './trace-retention-advice'

const EMPTY_EVIDENCE = { pinnedOutputs: new Set<string>(), deniedOutputs: new Set<string>() }

function event(
  id: string,
  body: TrajectoryBody,
  patch: { branch?: string; session?: string; context?: Known<TrajectoryContext> } = {}
): TrajectoryEvent {
  return {
    version: 1,
    id,
    revision: 1,
    source: { id: 'log-1', epoch: 'epoch-1', sequence: 1 },
    observedAt: '2026-12-26T00:00:00.000Z',
    scope: {
      project: 'project-1',
      host: 'host-1',
      objectiveRevision: null,
      session: patch.session ?? 'session-1',
      run: 'run-1',
      attempt: 'attempt-1',
      branch: patch.branch ?? 'main',
      turn: null
    },
    actor: { kind: 'agent', id: null },
    span: `span:${id}`,
    parentSpan: null,
    provenance: { producer: 'test', producerVersion: '1', basis: 'observed' },
    snapshot: null,
    coverage: { status: 'complete', missing: [] },
    ...(patch.context ? { context: patch.context } : {}),
    ...body
  }
}

function resultEvent(
  id: string,
  patch: { kind?: 'read' | 'recall'; branch?: string; session?: string } = {}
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
    },
    {
      branch: patch.branch,
      session: patch.session,
      context: {
        version: 1,
        result: {
          kind: patch.kind ?? 'read',
          output: 'diag-out',
          source: 'diag-1',
          revision: 'rev-1',
          characters: 8_000
        }
      }
    }
  )
}

function requestEvent(id: string, session?: string): TrajectoryEvent {
  return event(id, usageBody(), {
    session,
    context: requestContext({ said: ['hello'] }, undefined, ['diag-out']).context
  })
}

function usageBody() {
  return {
    type: 'usage' as const,
    inference: 'inf-1',
    model: { provider: 'anthropic', id: 'model-1' },
    retryOf: null,
    charge: 'new' as const,
    tokens: { input: 10_000, output: 5, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
    cost: { currency: 'USD', micros: '20000', quality: 'estimated' as const }
  }
}

function compactionEvent(id: string, branch?: string): TrajectoryEvent {
  return event(
    id,
    {
      type: 'compaction',
      trigger: 'automatic',
      tokensBefore: 50_000,
      tokensAfter: 10_000,
      outcome: 'success'
    },
    { branch }
  )
}

function settlementEvent(id: string): TrajectoryEvent {
  return event(id, {
    type: 'settlement',
    target: 'turn',
    outcome: 'success'
  })
}

/** A diagnostic evicted and recalled twice before compaction, then re-fetched after it. */
function history(): TrajectoryEvent[] {
  return [
    resultEvent('e1'),
    requestEvent('e2'),
    resultEvent('e3', { kind: 'recall' }),
    requestEvent('e4'),
    resultEvent('e5', { kind: 'recall' }),
    event('e6', usageBody()),
    compactionEvent('e7'),
    resultEvent('e8', { kind: 'recall' }),
    settlementEvent('e9')
  ]
}

describe('retentionAdvice', async () => {
  it('recommends from pre-compaction evidence and confirms it against post-compaction re-fetches', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      coverageMissing: 0
    })
    expect(advice.suggestion).toBe('defer_eviction')
    expect(advice.compactions).toBe(1)
    expect(advice.comparison?.verdict).toBe('supported')
    // 8,000 characters is 2,000 tokens; the window's own usage prices them at $0.004.
    expect(advice.projectedTokens).toBe(2_000)
    expect(advice.projectedMicros).toBe(4_000)
    expect(advice.evidenceIds).toContain('e2')
  })

  it('answers none with no_compaction when the history never compacted', async () => {
    const advice = await retentionAdvice({
      events: [resultEvent('e1'), requestEvent('e2')],
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      coverageMissing: 0
    })
    expect(advice).toMatchObject({
      suggestion: 'none',
      reasons: ['no_compaction'],
      comparison: null,
      compactions: 0
    })
  })

  it('excludes foreign-scope events from the evidence', async () => {
    const events = [
      resultEvent('f1', { session: 'session-2' }),
      requestEvent('f2', 'session-2'),
      resultEvent('f3', { kind: 'recall', session: 'session-2' }),
      resultEvent('e1'),
      requestEvent('e2'),
      resultEvent('e3', { kind: 'recall' }),
      compactionEvent('e4')
    ]
    const advice = await retentionAdvice({
      events,
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      coverageMissing: 0
    })
    // Scoped history recovered only once, below the retention threshold.
    expect(advice.suggestion).toBe('none')
    expect(advice.missing).toContain('foreign_scope_excluded')
    expect(advice.evidenceIds).not.toContain('f2')
  })

  it('marks the comparison unknown when the branch changed since compaction', async () => {
    const events = [
      ...history().slice(0, 7),
      resultEvent('e8', { kind: 'recall', branch: 'feature' })
    ]
    const advice = await retentionAdvice({
      events,
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      coverageMissing: 0
    })
    expect(advice.comparison?.verdict).toBe('unknown')
    expect(advice.comparison?.notes).toContain('branch_changed_since_compaction')
  })

  it('reports incomplete coverage instead of hiding it', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      coverageMissing: 3
    })
    expect(advice.missing).toContain('collection_incomplete')
  })

  it('replays shadow at the compaction cut against Observe and Advise, without acting', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      coverageMissing: 0
    })
    expect(advice.shadowReplay).toMatchObject({
      proposed: 'abstain',
      reason: 'inadequate_evidence',
      takenAction: null,
      nextStatus: null,
      guidance: { matched: 2, agreed: 2, disagreed: 0 }
    })
  })

  it('makes no retention recommendation without pin or denial evidence', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: null,
      coverageMissing: 0
    })
    expect(advice.suggestion).toBe('none')
    expect(advice.reasons).toContain('pin_or_denial_evidence_unavailable')
    expect(advice.missing).toContain('pin_evidence_unavailable')
    expect(advice.missing).toContain('denial_evidence_unavailable')
    expect(advice.evidenceIds).toEqual([])
    expect(advice.projectedTokens).toBe(0)
    expect(advice.shadowReplay).not.toBeNull()
  })

  it('refuses the replay when the compaction itself is undated', async () => {
    const events = history().map((entry) =>
      entry.id === 'e7' ? { ...entry, observedAt: { unknown: 'not_reported' } as const } : entry
    )
    const advice = await retentionAdvice({
      events,
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      coverageMissing: 0
    })
    expect(advice.shadowReplay).toMatchObject({ proposed: null, reason: 'no_dated_compaction' })
  })

  it('reads a whole project when no session is named', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: null,
      pinEvidence: EMPTY_EVIDENCE,
      coverageMissing: 0
    })
    expect(advice.suggestion).toBe('defer_eviction')
  })
})
